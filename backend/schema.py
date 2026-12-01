from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

Text = Annotated[str, StringConstraints(max_length=4000)]
Key = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$")]
Slug = Annotated[str, StringConstraints(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", max_length=80)]
Color = Annotated[str, StringConstraints(pattern=r"^#[a-fA-F0-9]{6}$")]
Style = Literal["", "coastal", "water", "light-section", "nocturne"]
Layout = Literal[
    "single-hero", "wide-hero", "diptych", "triptych", "feature-stack",
    "grid-2x2", "grid-2x3", "grid-2x4", "grid-3x3", "custom",
]
PRESET_COUNTS = {
    "single-hero": 1, "wide-hero": 1, "diptych": 2, "triptych": 3, "feature-stack": 3,
    "grid-2x2": 4, "grid-2x3": 6, "grid-2x4": 8, "grid-3x3": 9,
}


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, str_strip_whitespace=True)


class Rect(Model):
    x: float
    y: float
    w: float
    h: float


class Poster(Model):
    mediaId: UUID | None = None
    edgeColor: Color = "#796358"
    badge: Text = ""
    artist: Text = ""
    period: Text = ""
    paletteHint: Literal["sunlit-shore", "between-silence", "concrete-light", "nocturne"] = "sunlit-shore"
    styleHint: Literal["coastal", "water", "architecture", "nocturne"] = "coastal"
    summary: Text = ""


class Theme(Model):
    wallPreset: Literal["warm-gallery", "dark-gallery"] = "warm-gallery"
    printMedium: Literal["stretched-canvas"] = "stretched-canvas"
    accentColor: Color = "#796358"


class TitleWall(Model):
    style: Style = "coastal"
    lines: list[Text] = Field(default_factory=list, max_length=6)
    koreanTitle: Text = ""
    sideMetaLines: list[Text] = Field(default_factory=list, max_length=12)
    period: Text = ""
    venue: Text = ""


class Statement(Model):
    heading: Text = ""
    artistName: Text = ""
    signature: Text = ""
    paragraphs: list[Text] = Field(default_factory=list, max_length=12)
    quote: Text = ""
    curatorialHeading: Text = ""
    curatorialParagraphs: list[Text] = Field(default_factory=list, max_length=12)


class Panel(Model):
    id: Key
    mediaId: UUID | None = None
    indexLabel: Text = ""
    title: Text = ""
    aspectRatio: Annotated[str, StringConstraints(pattern=r"^(?:[1-9][0-9]{0,2} / [1-9][0-9]{0,2})?$")] = ""
    dimensions: Text = ""
    note: Text = ""


class Placard(Model):
    number: Text = ""
    title: Text = ""
    titleEn: Text = ""
    artist: Text = ""
    year: Text = ""
    medium: Text = ""
    dimensions: Text = ""
    curatorialNote: Text = ""
    artistQuote: Text = ""
    exif: dict[Literal["camera", "lens", "aperture", "shutter", "iso", "place"], Text] = Field(default_factory=dict)


class Station(Model):
    id: Key
    roomLabel: Text = ""
    layout: Layout = "single-hero"
    panels: list[Panel] = Field(default_factory=list, max_length=12)
    placard: Placard = Field(default_factory=Placard)
    placardVisible: bool = True
    desktop: dict[str, Rect] = Field(default_factory=dict, max_length=13)
    mobile: dict[str, Rect] | None = Field(default=None, max_length=13)


class Step(Model):
    type: Literal["title", "statement", "artwork", "credits"]
    stationId: Key | None = None
    visible: bool = True


class Credits(Model):
    closingQuote: Text = ""
    artist: Text = ""
    curator: Text = ""
    period: Text = ""
    totalWorks: Text = ""


class Exhibition(Model):
    slug: Slug
    order: int = Field(default=0, ge=0, le=99999)
    poster: Poster = Field(default_factory=Poster)
    theme: Theme = Field(default_factory=Theme)
    titleWall: TitleWall = Field(default_factory=TitleWall)
    artistStatement: Statement = Field(default_factory=Statement)
    stations: list[Station] = Field(default_factory=list, max_length=30)
    tour: list[Step] = Field(default_factory=list, max_length=33)
    credits: Credits = Field(default_factory=Credits)


class Save(Model):
    exhibition: Exhibition
    status: Literal["draft", "published"] = "draft"
    version: int | None = Field(default=None, ge=1)


class Login(Model):
    username: Annotated[str, StringConstraints(min_length=1, max_length=254)]
    password: Annotated[str, StringConstraints(min_length=1, max_length=512, strip_whitespace=False)]

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=False)


def visit_ids(exhibition):
    return {step.stationId for step in exhibition.tour if step.type == "artwork" and step.visible}


def structural_errors(exhibition):
    errors = []
    stations = [station.id for station in exhibition.stations]
    artwork_steps = [step.stationId for step in exhibition.tour if step.type == "artwork"]
    fixed_steps = [step.type for step in exhibition.tour if step.type != "artwork"]
    if len(stations) != len(set(stations)):
        errors.append("전시실 ID가 중복됩니다.")
    if sorted(fixed_steps) != ["credits", "statement", "title"] or any(
        step.stationId is not None for step in exhibition.tour if step.type != "artwork"
    ):
        errors.append("동선에는 제목 벽, 작가의 말, 크레딧이 한 번씩 있어야 합니다.")
    if len(artwork_steps) != len(stations) or set(artwork_steps) != set(stations):
        errors.append("동선에는 각 전시실이 한 번씩 있어야 합니다.")
    for station in exhibition.stations:
        ids = {panel.id for panel in station.panels}
        if len(ids) != len(station.panels):
            errors.append(f"{station.roomLabel or station.id} · 작품 ID가 중복됩니다.")
        ids.add("@placard")
        for coordinates in (station.desktop, station.mobile):
            if coordinates is not None and coordinates.keys() - ids:
                errors.append(f"{station.roomLabel or station.id} · 존재하지 않는 배치 항목이 있습니다.")
    return errors


def box_errors(coordinates, labels):
    errors = []
    valid = []
    for key, label in labels.items():
        rect = coordinates.get(key)
        if rect is None:
            errors.append(f"{label} 위치를 지정하세요.")
            continue
        if (min(rect.x, rect.y) < 0 or min(rect.w, rect.h) < .02
                or rect.x + rect.w > 1.000001 or rect.y + rect.h > 1.000001):
            errors.append(f"{label} 크기와 위치를 벽면 안으로 조정하세요.")
            continue
        for other_key, other in valid:
            if (min(rect.x + rect.w, other.x + other.w) - max(rect.x, other.x) > .000001
                    and min(rect.y + rect.h, other.y + other.h) - max(rect.y, other.y) > .000001):
                errors.append(f"{label} 및 {labels[other_key]} 영역이 겹칩니다.")
        valid.append((key, rect))
    return errors


def rendering_errors(exhibition):
    errors = []
    visible = visit_ids(exhibition)
    if not visible:
        errors.append("작품이 있는 전시실을 하나 이상 표시하세요.")
    for station in exhibition.stations:
        if station.id not in visible:
            continue
        room = station.roomLabel or station.placard.title or station.id
        count = PRESET_COUNTS.get(station.layout)
        if not station.panels or (count is not None and len(station.panels) != count):
            errors.append(f"{room} · {count}점의 작품을 배치하세요." if count else f"{room} · 작품을 추가하세요.")
        for index, panel in enumerate(station.panels, 1):
            if not panel.mediaId or not panel.title:
                errors.append(f"{room} · 작품 {index}의 사진과 제목을 입력하세요.")
        if station.placardVisible and not station.placard.title:
            errors.append(f"{room} · 명판 제목을 입력하세요.")
        if station.layout == "custom":
            labels = {panel.id: panel.title or f"작품 {i}" for i, panel in enumerate(station.panels, 1)}
            if station.placardVisible:
                labels["@placard"] = "명판"
            for label, boxes in (("데스크톱", station.desktop), ("모바일", station.mobile)):
                if boxes is not None:
                    errors.extend(f"{room} · {label} · {error}" for error in box_errors(boxes, labels))
    return errors


def publication_errors(exhibition):
    errors = rendering_errors(exhibition)
    if not exhibition.titleWall.koreanTitle or not exhibition.titleWall.lines or not all(exhibition.titleWall.lines):
        errors.append("c2gnoEx에 표시할 한글 제목과 영문 제목을 입력하세요.")
    if not exhibition.poster.artist or not exhibition.poster.period or not exhibition.poster.mediaId:
        errors.append("작가, 전시 기간, 포스터를 입력하세요.")
    return errors
