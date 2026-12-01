import shutil
from pathlib import Path

from fastapi import HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from .storage import MAX_UPLOAD_BYTES


def _cleanup_incomplete_uploads(staging: Path) -> None:
    for incomplete in staging.glob("upload-*"):
        if incomplete.is_dir() and not incomplete.is_symlink():
            shutil.rmtree(incomplete)


def _parse_upload_length(request: Request) -> int:
    try:
        return int(request.headers.get("content-length", "0"))
    except ValueError as exc:
        raise HTTPException(400, "잘못된 파일 크기입니다.") from exc


async def _stream_upload_to_file(request: Request, destination: Path, *, limit=MAX_UPLOAD_BYTES,
                                 too_large="사진은 20 MiB까지 업로드할 수 있습니다.") -> None:
    if _parse_upload_length(request) > limit:
        raise HTTPException(413, too_large)
    size = 0
    with destination.open("wb") as output:
        async for chunk in request.stream():
            size += len(chunk)
            if size > limit:
                raise HTTPException(413, too_large)
            if chunk:
                await run_in_threadpool(output.write, chunk)

