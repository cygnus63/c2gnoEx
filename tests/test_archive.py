import copy
import sqlite3
import tarfile
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from unittest import mock
from uuid import uuid4

from fastapi.testclient import TestClient
from PIL import Image

from backend.auth import hash_password
from backend.backup import backup, open_snapshot, restore
from backend.main import MAX_ACCOUNT_FAILURES, Settings, create_app
from backend.store import make_session_factory

ORIGIN = "https://archive.test"
PASSWORD = "test-only-admin-password"
WRITE = {"Origin": ORIGIN}


def login(client, headers, password=PASSWORD):
    csrf = client.get("/api/admin/csrf", headers=headers)
    csrf.raise_for_status()
    return client.post("/api/admin/session", headers={**headers, "X-CSRF-Token": csrf.json()["csrfToken"]},
                       json={"username": "editor", "password": password})


class ArchiveTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.directory.cleanup)
        cls.root = Path(cls.directory.name)
        cls.settings = Settings(cls.root / "archive", ORIGIN, "editor", hash_password(PASSWORD))
        cls.app = create_app(cls.settings)
        cls.admin = cls.enterClassContext(TestClient(cls.app, base_url=ORIGIN))
        cls.visitor = cls.enterClassContext(TestClient(cls.app, base_url=ORIGIN))
        response = login(cls.admin, WRITE)
        response.raise_for_status()
        cls.cookie = response.headers.get_list("set-cookie")[0]
        cls.write = {**WRITE, "X-CSRF-Token": response.json()["csrfToken"]}

    def test_admin_allowlist_excludes_proxy_address(self):
        settings = replace(self.settings, trust_internal_proxy=True, internal_tls=True,
                           admin_path="/admin-1234567890abcdef", trusted_nas_proxy="192.0.2.1")
        for allowed in ("192.0.2.1", "192.0.2.0/24"):
            with self.subTest(allowed=allowed), self.assertRaisesRegex(ValueError, "must exclude"):
                replace(settings, admin_allowed_ips=allowed).validate()

    def test_sqlite_connections_disable_trusted_schema(self):
        engine, _ = make_session_factory(self.settings.data)
        try:
            with engine.connect() as db:
                self.assertEqual(db.exec_driver_sql("PRAGMA trusted_schema").scalar_one(), 0)
            with open_snapshot(self.settings.data / "archive.sqlite3") as snapshot:
                self.assertEqual(snapshot.execute("PRAGMA trusted_schema").fetchone(), (0,))
        finally:
            engine.dispose()

    def test_missing_poster_is_generated_on_request(self):
        poster_url = self.visitor.get("/api/exhibitions").json()[0]["poster"]["image"]
        key = poster_url.split("/")[2]
        self.assertEqual(self.visitor.get(poster_url).status_code, 200)
        [poster] = self.settings.data.glob(f"*/derived/posters/{key}_poster.webp")
        [thumb] = self.settings.data.glob(f"*/derived/thumbs/{key}_thumb.webp")
        original_thumb = thumb.read_bytes()
        try:
            poster.unlink()
            thumb.write_bytes(b"not an image")
            self.assertEqual(self.visitor.get(poster_url).status_code, 404)
            self.assertFalse(poster.exists())
            thumb.write_bytes(original_thumb)
            response = self.visitor.get(poster_url)
            self.assertEqual(response.status_code, 200)
            self.assertTrue(poster.is_file())
            with Image.open(BytesIO(response.content)) as image:
                self.assertEqual(image.size, (426, 639))
        finally:
            thumb.write_bytes(original_thumb)

    def test_cli_restore_has_no_upload_size_limit(self):
        import backend.live_archive as live_archive
        snapshot = self.root / "cli-limit.tar.gz"
        backup(self.settings.data, snapshot)
        with mock.patch.object(live_archive, "extract_backup", wraps=live_archive.extract_backup) as extract:
            restore(snapshot, self.root / "cli-limit")
        self.assertIsNone(extract.call_args.kwargs["max_expanded"])

    def sample(self):
        response = self.admin.get("/api/admin/exhibitions/exh-sunlit-shore").json()
        exhibition = response["exhibition"]
        exhibition.pop("id")
        return exhibition

    def wait_media_ready(self, client, media_id):
        for _ in range(40):
            status_resp = client.get(f"/api/admin/media/{media_id}/status")
            self.assertEqual(status_resp.status_code, 200, status_resp.text)
            payload = status_resp.json()
            if payload["status"] == "ready":
                return payload
            if payload["status"] == "failed":
                self.fail(f"Media processing failed: {payload}")
            time.sleep(0.05)
        self.fail(f"Timed out waiting for media {media_id}")

    def uploaded_image(self):
        image = BytesIO()
        exif = Image.Exif()
        exif[274] = 6
        Image.new("RGB", (32, 16), "blue").save(image, format="JPEG", exif=exif)
        result = self.admin.post(
            "/api/admin/media",
            headers={**self.write, "X-Upload-Filename": "sample.jpg"},
            content=image.getvalue(),
        )
        self.assertEqual(result.status_code, 202, result.text)
        media_id = result.json()["id"]
        self.wait_media_ready(self.admin, media_id)
        return media_id

    def test_seed_and_public_routes(self):
        response = self.visitor.get("/api/exhibitions")
        self.assertEqual(response.status_code, 200)
        expected_count = 4
        self.assertEqual(len(response.json()), expected_count)
        for item in response.json():
            slug = item["slug"]
            self.assertNotIn("stations", item)
            self.assertEqual(self.visitor.get("/exhibitions/" + slug).status_code, 200)
            detail = self.visitor.get("/api/exhibitions/" + slug).json()
            poster_url = item["poster"]["image"]
            self.assertEqual(item["poster"]["artist"], detail["poster"]["artist"])
            self.assertEqual(detail["poster"]["image"], poster_url)
            poster = self.visitor.get(poster_url)
            self.assertEqual(poster.status_code, 200)
            with Image.open(BytesIO(poster.content)) as image:
                self.assertEqual(image.size, (426, 639))
            cached = self.visitor.get(poster_url, headers={"If-None-Match": poster.headers["etag"]})
            self.assertEqual(cached.status_code, 304)
            self.assertEqual([step["type"] for step in detail["tour"]][:2], ["title", "statement"])
            self.assertEqual(detail["tour"][-1]["type"], "credits")
            art = detail["stations"][0]["panels"][0]
            self.assertTrue(art["src"].endswith("/display"))
            self.assertTrue(art["thumbSrc"].endswith("/thumb"))
            self.assertEqual(self.visitor.get(art["src"]).headers["content-type"], "image/webp")
            self.assertEqual(self.visitor.get(art["thumbSrc"]).headers["content-type"], "image/webp")
        self.assertEqual(self.visitor.get("/health").json(), {"status": "ok"})
        self.assertEqual(self.visitor.get("/assets/exh1-hero.jpg").status_code, 404)
        self.assertEqual(self.visitor.get("/preview-data.js").status_code, 404)

    def test_parallel_gallery_images(self):
        routes = []
        for item in self.visitor.get("/api/exhibitions").json():
            detail = self.visitor.get("/api/exhibitions/" + item["slug"]).json()
            routes.extend(panel["src"] for station in detail["stations"] for panel in station["panels"])
        with ThreadPoolExecutor(max_workers=16) as clients:
            self.assertTrue(all(code == 200 for code in clients.map(
                lambda path: self.visitor.get(path).status_code, routes)))

    def test_auth_and_upload_boundaries(self):
        self.assertIn("HttpOnly", self.cookie)
        self.assertIn("Secure", self.cookie)
        self.assertIn("SameSite=lax", self.cookie)
        self.assertEqual(self.admin.get("/api/admin/session").json()["csrfToken"], self.write["X-CSRF-Token"])
        self.assertEqual(self.visitor.get("/api/admin/exhibitions").status_code, 401)
        self.assertEqual(self.visitor.get("/admin/preview/exh-sunlit-shore").status_code, 401)
        self.assertEqual(self.admin.post("/api/admin/media", headers={**self.write, "Origin": "https://other.test"}).status_code, 403)
        self.assertEqual(self.admin.post("/api/admin/media", headers=WRITE).status_code, 403)
        self.assertEqual(self.visitor.post("/api/admin/session", headers=WRITE).status_code, 403)
        self.assertEqual(self.admin.post("/api/admin/media", content=b"invalid image", headers=self.write).status_code, 422)
        oversized = self.admin.post("/api/admin/media",
            headers={**self.write, "Content-Length": str(20 * 1024 * 1024 + 1)}, content=b"x")
        self.assertEqual(oversized.status_code, 413)
        photo = self.uploaded_image()
        image_response = self.admin.get(f"/media/{photo}/display")
        with Image.open(BytesIO(image_response.content)) as image:
            self.assertEqual(image.size, (16, 32))
            self.assertEqual(len(image.getexif()), 0)
        self.assertEqual(self.visitor.get(f"/media/{photo}/display").status_code, 404)

    def test_local_admin_redirects_to_configured_origin(self):
        origin = "http://127.0.0.1:8921"
        alias = "http://localhost:8921"
        settings = Settings(self.root / "local-admin", origin, "editor", self.settings.password_hash)
        with TestClient(create_app(settings), base_url=origin) as client:
            response = client.get(alias + "/admin/?mode=test", follow_redirects=False)
            self.assertEqual(response.status_code, 307)
            self.assertEqual(response.headers["location"], origin + "/admin/?mode=test")
            self.assertEqual(client.get(response.headers["location"]).status_code, 200)
            self.assertEqual(login(client, {"Origin": alias}).status_code, 403)
            self.assertEqual(login(client, {"Origin": origin}).status_code, 200)

    def test_preview_unsaved_incomplete_exhibition(self):
        exhibition = self.sample()
        exhibition["slug"] = "unsaved-preview"
        station = exhibition["stations"][0]
        station["layout"] = "grid-2x3"
        station["panels"][0]["mediaId"] = self.uploaded_image()
        station["panels"][0]["title"] = ""
        route = "/api/admin/exhibitions/preview"
        self.assertEqual(self.visitor.get("/admin/preview/draft").status_code, 401)
        self.assertEqual(self.visitor.post(route, headers=WRITE, json=exhibition).status_code, 401)
        self.assertEqual(self.admin.get("/admin/preview/draft").status_code, 200)
        response = self.admin.post(route, headers=self.write, json=exhibition)
        self.assertEqual(response.status_code, 200, response.text)
        preview = response.json()
        self.assertEqual(preview["stations"][0]["layout"], "grid-2x3")
        self.assertEqual(preview["stations"][0]["panels"][0]["src"],
                         f"/media/{station['panels'][0]['mediaId']}/display")
        self.assertEqual(self.visitor.get("/exhibitions/unsaved-preview").status_code, 404)

    def test_edit_preview_publish_and_revoke(self):
        exhibition = self.sample()
        exhibition["slug"] = "layout-test"
        exhibition["titleWall"]["koreanTitle"] = "<em>Layout</em>"
        hidden = exhibition["stations"][1]
        hidden_photo = self.uploaded_image()
        hidden["panels"][0]["mediaId"] = hidden_photo
        station = exhibition["stations"][0]
        photo = self.uploaded_image()
        station["panels"][0]["mediaId"] = photo
        panel_id = station["panels"][0]["id"]
        station.update(layout="custom",
            desktop={panel_id: {"x": .05, "y": .10, "w": .50, "h": .60},
                     "@placard": {"x": .65, "y": .55, "w": .30, "h": .20}},
            mobile={panel_id: {"x": .08, "y": .05, "w": .84, "h": .45},
                    "@placard": {"x": .10, "y": .60, "w": .65, "h": .25}})
        exhibition["tour"].insert(0, exhibition["tour"].pop(2))
        for step in exhibition["tour"]:
            step["visible"] = step["stationId"] == station["id"]

        saved = self.admin.post("/api/admin/exhibitions", headers=self.write, json={"exhibition": exhibition})
        self.assertEqual(saved.status_code, 201, saved.text)
        initial = saved.json()
        key = initial["exhibition"]["id"]
        route = "/api/admin/exhibitions/" + key
        public_route = "/api/exhibitions/layout-test"
        self.assertEqual(self.visitor.get("/exhibitions/layout-test").status_code, 404)
        self.assertEqual(self.visitor.get(f"/media/{photo}/thumb").status_code, 404)
        self.assertEqual(self.visitor.get(route + "/preview").status_code, 401)
        preview = self.admin.get(route + "/preview").json()
        self.assertEqual(preview["stations"][0]["mobile"], station["mobile"])

        for mutation in ("overlap", "overflow", "missing"):
            broken = copy.deepcopy(exhibition)
            if mutation == "overlap":
                broken["stations"][0]["mobile"]["@placard"].update(y=.1)
            elif mutation == "overflow":
                broken["stations"][0]["desktop"][panel_id].update(w=2)
            else:
                del broken["stations"][0]["mobile"][panel_id]
            invalid = self.admin.put(route, headers=self.write,
                json={"exhibition": broken, "status": "published", "version": initial["version"]})
            self.assertEqual(invalid.status_code, 422, mutation)

        result = self.admin.put(route, headers=self.write,
            json={"exhibition": exhibition, "status": "published", "version": initial["version"]})
        self.assertEqual(result.status_code, 200, result.text)
        self.assertTrue(result.json()["slugLocked"])
        detail = self.visitor.get(public_route).json()
        self.assertEqual(detail["tour"][0]["stationId"], station["id"])
        self.assertEqual(detail["stations"][0]["desktop"], preview["stations"][0]["desktop"])
        self.assertEqual(detail["stations"][0]["mobile"], preview["stations"][0]["mobile"])
        self.assertNotIn("artistStatement", detail)
        self.assertNotIn("credits", detail)
        self.assertEqual(len(detail["stations"]), 1)
        self.assertEqual(self.visitor.get(f"/media/{photo}/display").status_code, 200)
        self.assertEqual(self.visitor.get(f"/media/{hidden_photo}/display").status_code, 404)

        exhibition["titleWall"]["koreanTitle"] = "공개 수정"
        update_response = self.admin.put(route, headers=self.write,
            json={"exhibition": exhibition, "status": "published", "version": result.json()["version"]})
        self.assertEqual(update_response.status_code, 200, update_response.text)
        self.assertEqual(self.visitor.get(public_route).json()["titleWall"]["koreanTitle"], "공개 수정")
        stale = self.admin.put(route, headers=self.write, json={"exhibition": exhibition, "version": initial["version"]})
        self.assertEqual(stale.status_code, 409)

        hidden_response = self.admin.put(route, headers=self.write,
            json={"exhibition": exhibition, "status": "draft", "version": update_response.json()["version"]})
        self.assertEqual(hidden_response.status_code, 200, hidden_response.text)
        self.assertEqual(self.visitor.get("/exhibitions/layout-test").status_code, 404)
        self.assertEqual(self.visitor.get(public_route).status_code, 404)
        self.assertEqual(self.visitor.get(f"/media/{photo}/display").status_code, 404)

    def test_restart_and_backup_restore(self):
        exhibition = self.sample()
        exhibition["slug"] = "backup-wall"
        photo = self.uploaded_image()
        exhibition["poster"]["mediaId"] = photo
        station = exhibition["stations"][0]
        station["layout"] = "custom"
        station["desktop"] = {station["panels"][0]["id"]: {"x": .05, "y": .10, "w": .50, "h": .60}}
        saved = self.admin.post("/api/admin/exhibitions", headers=self.write, json={"exhibition": exhibition})
        self.assertEqual(saved.status_code, 201, saved.text)
        key = saved.json()["exhibition"]["id"]
        previous = self.admin.get("/api/admin/exhibitions").json()
        poster_url = next(item["posterThumb"] for item in previous if item["id"] == key)
        self.assertEqual(self.visitor.get(poster_url).status_code, 404)
        with Image.open(BytesIO(self.admin.get(poster_url).content)) as poster:
            self.assertEqual(poster.size, (16, 24))
        with Image.open(BytesIO(self.admin.get(f"/media/{photo}/thumb").content)) as thumb:
            self.assertEqual(thumb.size, (16, 32))
        with TestClient(create_app(self.settings), base_url=ORIGIN) as restarted:
            self.assertEqual(restarted.get("/health").status_code, 200)
            self.assertEqual(len(restarted.get("/api/exhibitions").json()), 4)
        snapshot = self.root / "backup.tar.gz"
        backup(self.settings.data, snapshot)
        destination = self.root / "restored"
        restore(snapshot, destination)
        restored = Settings(destination, ORIGIN, self.settings.username, self.settings.password_hash)
        with TestClient(create_app(restored), base_url=ORIGIN, cookies=self.admin.cookies) as client:
            self.assertEqual(client.get("/api/admin/exhibitions").status_code, 401)
            self.assertEqual(login(client, WRITE).status_code, 200)
            self.assertEqual(client.get("/api/admin/exhibitions").json(), previous)
            detail = client.get("/api/admin/exhibitions/" + key).json()["exhibition"]
            self.assertEqual(detail["stations"][0]["desktop"], station["desktop"])
            self.assertEqual(detail["poster"]["mediaId"], photo)
            self.assertEqual(client.get(f"/media/{photo}/display").status_code, 200)
            url = client.get("/api/exhibitions").json()[0]["poster"]["image"]
            self.assertEqual(client.get(url).status_code, 200)

    def test_admin_backup_and_live_restore(self):
        destination = self.root / "live-restore"
        snapshot = self.root / "live-source.tar.gz"
        backup(self.settings.data, snapshot)
        restore(snapshot, destination)

        legacy = self.root / "legacy.tar.gz"
        with tarfile.open(legacy, "w:gz") as archive:
            archive.add(destination / "archive.sqlite3", "archive.sqlite3", recursive=False)
            for entry in sorted((destination / "media" / "derived" / "webp").glob("*.webp")):
                archive.add(entry, f"media/{entry.stem}-display.webp", recursive=False)
            for entry in sorted((destination / "media" / "derived" / "thumbs").glob("*_thumb.webp")):
                key = entry.name[:-len("_thumb.webp")]
                archive.add(entry, f"media/{key}-thumb.webp", recursive=False)

        settings = Settings(destination, ORIGIN, self.settings.username, self.settings.password_hash)
        app = create_app(settings)
        with TestClient(app, base_url=ORIGIN) as client:
            self.assertEqual(client.get("/api/admin/backup").status_code, 401)
            self.assertEqual(client.post("/api/admin/restore", headers=WRITE).status_code, 401)
            session = login(client, WRITE)
            self.assertEqual(session.status_code, 200)
            write = {**WRITE, "X-CSRF-Token": session.json()["csrfToken"]}
            other_cookies = dict(client.cookies)
            baseline = client.get("/api/admin/exhibitions").json()
            url = client.get("/api/exhibitions").json()[0]["poster"]["image"]
            baseline_photo = client.get(url).content
            downloaded = client.get("/api/admin/backup")
            self.assertEqual(downloaded.status_code, 200, downloaded.content[:160])
            self.assertEqual(downloaded.headers["cache-control"], "no-store")
            self.assertIn(".tar.gz", downloaded.headers["content-disposition"])
            self.assertFalse(list((destination / "staging").glob("backup-*")))

            exhibition = self.sample()
            exhibition["slug"] = "created-after-backup"
            saved = client.post("/api/admin/exhibitions", headers=write, json={"exhibition": exhibition})
            self.assertEqual(saved.status_code, 201, saved.text)
            key = saved.json()["exhibition"]["id"]

            photo = BytesIO()
            Image.new("RGB", (32, 16), "blue").save(photo, format="JPEG")
            upload = client.post(
                "/api/admin/media",
                headers={**write, "X-Upload-Filename": "later.jpg"},
                content=photo.getvalue(),
            )
            self.assertEqual(upload.status_code, 202, upload.text)
            later_id = upload.json()["id"]
            self.wait_media_ready(client, later_id)
            later_photo = upload.json()["thumbnail"]

            self.assertEqual(client.post("/api/admin/restore", headers=WRITE).status_code, 403)
            damaged = client.post("/api/admin/restore", headers=write, content=downloaded.content[:-8])
            self.assertEqual(damaged.status_code, 422, damaged.text)
            self.assertEqual(client.get("/api/admin/exhibitions/" + key).status_code, 200)
            self.assertEqual(client.get(later_photo).status_code, 200)

            result = client.post("/api/admin/restore", headers=write, content=legacy.read_bytes())
            self.assertEqual(result.status_code, 204, result.text)
            self.assertEqual(client.get(url).content, baseline_photo)
            self.assertEqual(client.get("/api/admin/session", headers={
                "Cookie": f"archive_session={other_cookies['archive_session']}"
            }).status_code, 401)
            self.assertEqual(login(client, WRITE).status_code, 200)
            self.assertEqual(client.get("/api/admin/exhibitions").json(), baseline)
            self.assertEqual(client.get(later_photo).status_code, 404)

            session = client.get("/api/admin/session").json()
            write["X-CSRF-Token"] = session["csrfToken"]
            result = client.post("/api/admin/restore", headers=write, content=downloaded.content)
            self.assertEqual(result.status_code, 204, result.text)
            self.assertEqual(login(client, WRITE).status_code, 200)
            downloaded_again = client.get("/api/admin/backup")
            self.assertEqual(downloaded_again.status_code, 200)
            snapshot.write_bytes(downloaded_again.content)
        portable = self.root / "live-portable"
        restore(snapshot, portable)
        self.assertTrue(list((portable / "media").rglob("*.webp")))

    def test_account_lockout_survives_restart(self):
        settings = Settings(self.root / "lockout", ORIGIN, "editor", self.settings.password_hash)
        with TestClient(create_app(settings), base_url=ORIGIN) as client:
            for _ in range(MAX_ACCOUNT_FAILURES - 1):
                self.assertEqual(login(client, WRITE, "test-incorrect-password").status_code, 401)
            blocked = login(client, WRITE, "test-incorrect-password")
            self.assertEqual(blocked.status_code, 429)
            self.assertGreater(int(blocked.headers["Retry-After"]), 0)
        with TestClient(create_app(settings), base_url=ORIGIN) as restarted:
            self.assertEqual(login(restarted, WRITE).status_code, 429)

    def test_nas_admin_network_and_transport(self):
        settings = Settings(self.settings.data, ORIGIN, "editor", self.settings.password_hash,
                            trust_internal_proxy=True, admin_path="/admin-1234567890abcdef",
                            admin_allowed_ips="192.0.2.10", trusted_nas_proxy="192.0.2.1", internal_tls=True)
        tls = {"X-Archive-Scheme": "https"}
        permitted = {**tls, "X-Archive-Client": "192.0.2.10"}
        blocked = {**tls, "X-Archive-Client": "192.0.2.11"}
        with TestClient(create_app(settings), base_url="http://proxy.test") as client:
            redirect = client.get("/exhibitions/sunlit-shore?view=gallery", follow_redirects=False)
            self.assertEqual(redirect.status_code, 308)
            self.assertEqual(redirect.headers["Location"], ORIGIN + "/exhibitions/sunlit-shore?view=gallery")
            self.assertEqual(client.post("/api/admin/session").status_code, 403)
            self.assertEqual(client.get("/admin/", headers=permitted).status_code, 404)
            self.assertEqual(client.get(settings.admin_path + "/", headers=blocked).status_code, 404)
            self.assertEqual(client.get("/api/admin/session", headers=blocked).status_code, 404)
            page = client.get(settings.admin_path + "/", headers=permitted)
            self.assertEqual(page.status_code, 200)
            self.assertEqual(page.headers["Referrer-Policy"], "no-referrer")
            self.assertIn("frame-ancestors 'self'", page.headers["Content-Security-Policy"])
            self.assertIn("max-age=", page.headers["Strict-Transport-Security"])
            gallery = client.get("/exhibitions/sunlit-shore", headers=blocked)
            self.assertEqual(gallery.status_code, 200)
            self.assertIn('<base href="/">', gallery.text)

    def test_watermark_resize_and_originals_protection(self):
        raw = BytesIO()
        Image.new("RGB", (3000, 2000), "black").save(raw, format="JPEG")
        result = self.admin.post(
            "/api/admin/media",
            headers={**self.write, "X-Upload-Filename": "large.jpg"},
            content=raw.getvalue(),
        )
        self.assertEqual(result.status_code, 202, result.text)
        media_id = result.json()["id"]
        self.wait_media_ready(self.admin, media_id)

        media_dir = self.settings.data / "media"
        self.assertTrue((media_dir / "originals" / f"{media_id}.jpg").is_file())
        self.assertTrue((media_dir / "derived" / "webp" / f"{media_id}.webp").is_file())
        self.assertTrue((media_dir / "derived" / "thumbs" / f"{media_id}_thumb.webp").is_file())

        self.assertEqual(self.visitor.get(f"/media/originals/{media_id}.jpg").status_code, 403)
        self.assertEqual(self.admin.get(f"/media/originals/{media_id}.jpg").status_code, 403)

        display_resp = self.admin.get(f"/media/{media_id}/display")
        self.assertEqual(display_resp.status_code, 200)
        with Image.open(BytesIO(display_resp.content)) as display_img:
            self.assertEqual(display_img.size, (2048, 1365))
            self.assertEqual(len(display_img.getexif()), 0)
            top_left = display_img.getpixel((10, 10))
            self.assertLess(max(top_left), 10)
            bottom_box = display_img.crop((820, 1180, 1228, 1330))
            self.assertGreater(max(hi for _, hi in bottom_box.getextrema()), 40)

        thumb_resp = self.admin.get(f"/media/{media_id}/thumb")
        self.assertEqual(thumb_resp.status_code, 200)
        with Image.open(BytesIO(thumb_resp.content)) as thumb_img:
            self.assertEqual(thumb_img.size, (640, 427))
            self.assertEqual(len(thumb_img.getexif()), 0)
            bottom_box = thumb_img.crop((240, 350, 400, 420))
            self.assertLess(max(hi for _, hi in bottom_box.getextrema()), 10)

    def test_upload_validation_and_processing_cleanup(self):
        jpg = BytesIO()
        Image.new("RGB", (64, 64), "black").save(jpg, format="JPEG")
        self.assertEqual(
            self.admin.post(
                "/api/admin/media",
                headers={**self.write, "X-Upload-Filename": "bad.webp"},
                content=jpg.getvalue(),
            ).status_code,
            400,
        )
        self.assertEqual(
            self.admin.post(
                "/api/admin/media",
                headers={**self.write, "X-Upload-Filename": "bad.gif"},
                content=jpg.getvalue(),
            ).status_code,
            400,
        )

        webp = BytesIO()
        Image.new("RGB", (64, 64), "black").save(webp, format="WEBP")
        self.assertEqual(
            self.admin.post(
                "/api/admin/media",
                headers={**self.write, "X-Upload-Filename": "fake.jpg"},
                content=webp.getvalue(),
            ).status_code,
            422,
        )

        self.assertFalse(list((self.settings.data / ".processing").glob("upload-*")))

    def test_startup_migrates_legacy_flat_media(self):
        legacy_root = self.root / "legacy-migration"
        settings = Settings(legacy_root, ORIGIN, "editor", self.settings.password_hash)
        with TestClient(create_app(settings), base_url=ORIGIN):
            pass

        custom_key = str(uuid4())
        media_dir = legacy_root / "media"
        Image.new("RGB", (1200, 800), "black").save(media_dir / f"{custom_key}-display.webp", "WEBP")
        Image.new("RGB", (400, 267), "black").save(media_dir / f"{custom_key}-thumb.webp", "WEBP")

        db_path = legacy_root / "archive.sqlite3"
        with sqlite3.connect(db_path) as conn:
            conn.execute("INSERT INTO media (id) VALUES (?)", (custom_key,))
            conn.execute("DELETE FROM settings WHERE key = 'media_pipeline_v2'")
            conn.commit()

        with TestClient(create_app(settings), base_url=ORIGIN) as client:
            self.assertEqual(login(client, WRITE).status_code, 200)
            migrated_display = media_dir / "derived" / "webp" / f"{custom_key}.webp"
            migrated_thumb = media_dir / "derived" / "thumbs" / f"{custom_key}_thumb.webp"
            self.assertTrue(migrated_display.is_file())
            self.assertTrue(migrated_thumb.is_file())
            self.assertFalse((media_dir / f"{custom_key}-display.webp").exists())
            self.assertFalse((media_dir / f"{custom_key}-thumb.webp").exists())
            with Image.open(migrated_display) as img:
                bottom_box = img.crop((480, 680, 720, 770))
                self.assertGreater(max(hi for _, hi in bottom_box.getextrema()), 40)
            with sqlite3.connect(db_path) as conn:
                row = conn.execute("SELECT value FROM settings WHERE key = 'media_pipeline_v2'").fetchone()
                self.assertEqual(row, ("1",))


if __name__ == "__main__":
    unittest.main()
