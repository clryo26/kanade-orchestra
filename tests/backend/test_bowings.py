"""HTTP contracts with isolated local data, generated images and synthetic storage."""
import io
import json
import os
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import MagicMock
from urllib.parse import quote
from uuid import UUID, uuid4

import pytest
from PIL import Image

from src.backend.repositories import bowing_repository as repo
from src.backend.services import bowing_cleanup_service as cleanup
from src.backend.services import sheet_storage_service as storage

BASE = "/api/bowings"
PDF = b"%PDF-1.4\nscore"
HEADERS = {"X-Device-Id": "bow-member"}
FIELDS = dict(performance_id=1, performance_title="Concert", piece="Sym", part="1st Violin")


def member(env, part="Violin", permission="一般", **extra):
    env.save_json_data("members", [dict(id=1, part=part, permission=permission, name="Player", **extra)])


@pytest.fixture
def api(client, backend_env, seed_device_fn, monkeypatch):
    from src.backend.services import recording_asset_service, recording_upload_service
    for module in (recording_asset_service, recording_upload_service):
        monkeypatch.setattr(module, "UPLOAD_DIR", backend_env.UPLOAD_DIR)
        monkeypatch.setattr(module, "CONVERTED_DIR", backend_env.CONVERTED_DIR)
    member(backend_env, is_recording_manager=True)
    seed_device_fn(device_id="bow-member", member_id=1, permission="一般")
    backend_env.save_json_data("performances", [{"id": 1, "title": "Concert"}])
    return client


def change(api, kind="post", row=None, key=None, content=PDF, name="part.pdf", headers=None, **fields):
    request_headers = {**HEADERS, "Idempotency-Key": key or str(uuid4()), **(headers or {})}
    url = BASE if row is None else f"{BASE}/{row}"
    if kind == "delete":
        return api.request("DELETE", url, headers=request_headers, json=fields)
    data = {**FIELDS, **fields} if kind == "post" else fields
    files = {"file": (name, content, "application/octet-stream")} if content is not None else {}
    return api.request(kind.upper(), url, data=data, files=files, headers=request_headers)


def image_bytes(fmt="JPEG", size=(72, 48), orientation=1):
    from pillow_heif import register_heif_opener
    register_heif_opener()
    image = Image.new("RGB", size, "blue")
    image.paste("red", (0, 0, size[0] // 2, size[1]))
    exif = Image.Exif()
    exif[274] = orientation
    exif[34853] = {1: "N", 2: (35, 0, 0)}
    out = io.BytesIO()
    image.save(out, fmt, exif=exif.tobytes())
    return out.getvalue()


def stored(row_id):
    with repo.transaction() as cur:
        return repo.row(cur, row_id)


def public_only(response):
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    for field in ("object_name", "thumb_object_name", "source", "file_id", "created_by_member_id"):
        assert f'"{field}"' not in response.text
    assert "sheets/bowings/v1/" not in response.text
    return response.json()


def test_publication_order_replay_and_names(api, backend_env):
    key = str(uuid4())
    one = public_only(change(api, key=key, sort_order=2))["file"]
    assert public_only(change(api, key=key, sort_order=2))["file"] == one
    assert change(api, key=key, sort_order=2, content=PDF + b"different").status_code == 409
    two = public_only(change(api, sort_order=0))["file"]
    three = public_only(change(api))["file"]
    tied = public_only(change(api, sort_order=2))["file"]
    assert three["sort_order"] == 3 and one["heading"] == ""
    listing = public_only(api.get(BASE, headers=HEADERS, params=dict(piece="Sym", performance_id=1, part="1st Violin")))
    assert listing["files"] == [dict(row, can_delete=True, is_new=True) for row in (two, one, tied, three)]
    assert listing["parts"] == ["1st Violin", "2nd Violin", "Viola", "Cello", "Contrabass"]
    assert listing["editable_parts"] == listing["parts"][:2]
    assert api.get(BASE, headers=HEADERS, params={"piece": "absent"}).json()["files"] == []
    first_path, second_path = (stored(row["id"])["object_name"] for row in (one, two))
    assert first_path != second_path
    url = f"{BASE}/{one['id']}"
    assert api.get(url + "/thumbnail", headers=HEADERS).status_code == 404
    download = api.get(url + "/file?download=1", headers=HEADERS)
    assert download.content == PDF and download.headers["content-disposition"].startswith("attachment")
    assert download.headers["cache-control"] == "private, no-store" and download.headers["x-content-type-options"] == "nosniff"
    original = stored(one["id"])
    assert change(api, "put", one["id"], expected_revision=1, content=None).status_code == 422
    assert stored(one["id"]) == original
    assert (backend_env.UPLOAD_DIR / first_path).read_bytes() == PDF
    assert change(api, "put", one["id"]).status_code == 428
    new = public_only(change(api, "put", one["id"], expected_revision=1, heading="Revised"))["file"]
    assert new["revision"] == 2 and new["sort_order"] == 2 and new["heading"] == "Revised"
    replacement_path = stored(one["id"])["object_name"]
    assert len({first_path, second_path, replacement_path}) == 3
    for path in (first_path, second_path, replacement_path):
        assert path.startswith("sheets/bowings/v1/") and path.endswith(".pdf")
        assert UUID(Path(path).stem).version == 4
        assert key not in path and "part.pdf" not in path
    assert not (backend_env.UPLOAD_DIR / first_path).exists()
    published = stored(one["id"])
    for verb in ["put", "delete"]:
        assert change(api, verb, one["id"], expected_revision=1).status_code == 409
        assert stored(one["id"]) == published
        assert (backend_env.UPLOAD_DIR / replacement_path).read_bytes() == PDF
    public_only(api.get(f"{BASE}/operations/{key}", headers=HEADERS))
    assert change(api, "delete", one["id"]).status_code == 428
    assert public_only(change(api, "delete", one["id"], expected_revision=2))["cleanup"] == "completed"


@pytest.mark.parametrize("route", ["/api/bootstrap", "/api/bootstrap-core", "/api/bootstrap-lite"])
def test_bowings_leave_bootstrap_payload_and_etag_unchanged(api, route):
    before = api.get(route, headers=HEADERS)
    assert before.status_code == 200
    public_only(change(api, piece="Bowing-only piece"))
    after = api.get(route, headers=HEADERS)
    assert after.status_code == 200
    assert after.json() == before.json()
    assert '"bowings"' not in after.text and "Bowing-only piece" not in after.text
    if route == "/api/bootstrap":
        assert before.headers["cache-control"] == after.headers["cache-control"] == "no-store"
        assert "etag" not in before.headers and "etag" not in after.headers
        return
    assert after.headers["etag"] == before.headers["etag"]
    cached = api.get(route, headers={**HEADERS, "If-None-Match": before.headers["etag"]})
    assert cached.status_code == 304


def test_sheet_listing_and_delivery_are_independent_of_bowings(api, backend_env):
    # Sheet operations identify the actor by member ID and creation time.
    member(backend_env, is_sheet_manager=True, created_at="2026-01-01T00:00:00+09:00")
    sheet = api.post(
        "/api/sheets/upload",
        headers={**HEADERS, "Idempotency-Key": str(uuid4())},
        data={"performance_id": 1, "performance_title": "Concert", "piece": "Sym"},
        files={"file": ("sheet.pdf", PDF, "application/pdf")},
    )
    assert sheet.status_code == 200, sheet.text
    before = api.get("/api/sheets", headers=HEADERS)
    assert before.status_code == 200 and len(before.json()["files"]) == 1
    sheet_file = before.json()["files"][0]
    bowing = public_only(change(api, content=image_bytes(), name="bow.jpg"))["file"]
    after = api.get("/api/sheets", headers=HEADERS)
    assert after.status_code == 200 and after.json() == before.json()
    for field, disposition in (("view_url", "inline"), ("download_url", "attachment")):
        served = api.get(sheet_file[field], headers=HEADERS)
        assert served.status_code == 200, served.text
        assert served.content == PDF
        assert served.headers["content-type"] == "application/pdf"
        assert served.headers["content-disposition"].startswith(disposition)
    row = stored(bowing["id"])
    for name in (row["object_name"], row["thumb_object_name"]):
        for action in ("view", "download", "cloud/view", "cloud/download"):
            assert api.get(f"/api/sheets/{action}/{name}", headers=HEADERS).status_code == 404


@pytest.mark.parametrize("method,path", [("get", ""), ("get", "/1/file"), ("get", "/1/thumbnail"),
                                         ("get", "/operations/" + str(uuid4())), ("post", ""), ("put", "/1"), ("delete", "/1")])
def test_authentication_required(api, method, path):
    request = {}
    if method in ("post", "put", "delete"):
        request["headers"] = {"Idempotency-Key": str(uuid4())}
    if method in ("post", "put"):
        request["files"] = {"file": ("part.pdf", PDF)}
        request["data"] = FIELDS if method == "post" else {"expected_revision": 1}
    if method == "delete":
        request["json"] = {"expected_revision": 1}
    assert api.request(method, BASE + path, **request).status_code == 401


@pytest.mark.parametrize("part,editable", [
    ("Violin", ["1st Violin", "2nd Violin"]), (" ＶｉＯｌｉｎ ", ["1st Violin", "2nd Violin"]), ("Viola", ["Viola"]),
    ("Cello", ["Cello"]), ("Contrabass", ["Contrabass"]), ("Violin I", []), ("Flute", [])])
def test_current_part_only(api, backend_env, part, editable):
    member(backend_env, part)
    assert api.get(BASE, headers=HEADERS).json()["editable_parts"] == editable
    for target in ["1st Violin", "2nd Violin", "Viola", "Cello", "Contrabass"]:
        created = change(api, part=target)
        assert created.status_code == (200 if target in editable else 403)
        if target in editable:
            row_id = created.json()["file"]["id"]
            assert change(api, "put", row_id, expected_revision=1).status_code == 200
            assert change(api, "delete", row_id, expected_revision=2).status_code == 200
    assert change(api, part="Violin").status_code == 422


@pytest.mark.parametrize("permission,part,sheet_manager", [
    ("一般", "Flute", False), ("エキストラ", "Violin", False),
    ("管理者", "Cello", False), ("一般", "Cello", True),
])
def test_read_only_and_locked_part(api, backend_env, permission, part, sheet_manager):
    row = change(api, content=image_bytes(), name="a.jpg").json()["file"]
    member(backend_env, part, permission, system_access_until="2099-01-01", is_sheet_manager=sheet_manager)
    for path in ("", f"/{row['id']}/file", f"/{row['id']}/thumbnail"):
        assert api.get(BASE + path, headers=HEADERS).status_code == 200
    own_part = "Cello" if part == "Cello" else "1st Violin"
    assert api.get(BASE, headers=HEADERS).json()["editable_parts"] == (["Cello"] if part == "Cello" else [])
    assert change(api, part=own_part).status_code == (200 if part == "Cello" else 403)
    assert change(api).status_code == 403
    assert change(api, "put", row["id"], expected_revision=1, part=part).status_code == 403
    deleted = change(api, "delete", row["id"], expected_revision=1, part=part)
    assert deleted.status_code == (403 if permission == "エキストラ" else 200)


@pytest.mark.parametrize("invalid", ["hidden", "deleted", "expired"])
def test_unregistered_or_expired(api, backend_env, seed_device_fn, invalid):
    key = str(uuid4())
    row = public_only(change(api, key=key, content=image_bytes(), name="a.jpg"))["file"]
    headers = HEADERS
    if invalid == "hidden":
        seed_device_fn(device_id="hidden", permission="システム管理者")
        headers = {"X-Device-Id": "hidden"}
    elif invalid == "deleted":
        backend_env.save_json_data("members", [])
    else:
        member(backend_env, permission="エキストラ", system_access_until="2000-01-01")
    for path in ("", f"/{row['id']}/file", f"/{row['id']}/thumbnail", f"/operations/{key}"):
        assert api.get(BASE + path, headers=headers).status_code == 403


@pytest.mark.parametrize("fmt", ["JPEG", "HEIF"])
def test_normalized_images(api, fmt):
    payload = image_bytes(fmt, (3000, 1500), orientation=6)
    with Image.open(io.BytesIO(payload)) as original:
        assert original.getexif().get_ifd(34853)[1] == "N"
    row = public_only(change(api, content=payload, name="phone.bin"))["file"]
    for suffix, size in [("file", (1200, 2400)), ("thumbnail", (200, 400))]:
        data = api.get(f"{BASE}/{row['id']}/{suffix}", headers=HEADERS)
        with Image.open(io.BytesIO(data.content)) as image:
            assert image.format == "WEBP" and image.size == size
            upper = image.getpixel((image.width // 2, image.height // 4))
            lower = image.getpixel((image.width // 2, image.height * 3 // 4))
            assert upper[0] > upper[2] and lower[2] > lower[0]
            assert not image.getexif() and not {"xmp", "icc_profile"}.intersection(image.info)
    record = stored(row["id"])
    file_id = UUID(Path(record["object_name"]).stem)
    assert file_id.version == 4
    assert record["thumb_object_name"] == record["object_name"].removesuffix(".webp") + "_thumb.webp"


def test_file_limits_and_busy_converter(api, monkeypatch):
    from src.backend.services import member_photo_service
    data = PDF.ljust(30 * 1024 * 1024, b" ")
    row = public_only(change(api, content=data))["file"]
    assert row["size_bytes"] == len(data)
    assert change(api, content=data + b"x").status_code == 413
    assert change(api, content=b"not PDF").status_code == 415
    assert public_only(api.get(BASE, headers=HEADERS))["files"] == [dict(row, can_delete=True, is_new=True)]
    key = str(uuid4())
    img = image_bytes()
    with monkeypatch.context() as patch:
        worker = MagicMock()
        worker.acquire.return_value = False
        patch.setattr(member_photo_service, "_worker", worker)
        assert change(api, key=key, content=img, name="x.jpg").status_code == 503
    assert change(api, key=key, content=img, name="x.jpg").status_code == 200


def test_partial_save_preserves_original_and_recovers(api, backend_env, monkeypatch):
    img = image_bytes()
    row = change(api, content=img, name="a.jpg").json()["file"]
    row_id = row["id"]
    urls = [f"{BASE}/{row_id}/file", f"{BASE}/{row_id}/thumbnail"]
    before = [api.get(url, headers=HEADERS).content for url in urls]
    key = str(uuid4())
    upload = storage.upload_new
    attempted = []

    def partial(name, content, mime):
        upload(name, content, mime)
        attempted.append(backend_env.UPLOAD_DIR / name)
        if name.endswith("_thumb.webp"):
            raise TimeoutError("acknowledgement lost")

    with monkeypatch.context() as patch:
        patch.setattr(storage, "upload_new", partial)
        assert change(api, "put", row_id, key, img, "x.jpg", expected_revision=1).status_code == 503
    assert [api.get(url, headers=HEADERS).content for url in urls] == before
    assert public_only(api.get(BASE, headers=HEADERS))["files"] == [dict(row, can_delete=True, is_new=True)]
    assert not attempted[0].exists() and attempted[1].exists()
    for _ in range(2):
        assert change(api, "put", row_id, key, img, "x.jpg", expected_revision=1).json()["file"]["revision"] == 2
    assert attempted[1].exists()
    with repo.transaction() as cur:
        eligible = repo.db_now(cur) - timedelta(hours=24, minutes=1)
        cur.execute("UPDATE bowing_objects SET created_at=%s,next_attempt_at=%s WHERE state='staged'",
                    (eligible, eligible))
    cleanup.run(execute=True)
    assert not attempted[1].exists()


@pytest.mark.parametrize("resume", ["same", "change", "list", "script"])
@pytest.mark.parametrize("stop", [False, True])
@pytest.mark.parametrize("kind", ["put", "delete"])
def test_cleanup_resume(api, backend_env, monkeypatch, resume, stop, capsys, kind):
    from scripts import cleanup_sheet_storage
    row = change(api, content=image_bytes(), name="a.jpg").json()["file"]
    old = stored(row["id"])
    paths = [backend_env.UPLOAD_DIR / old[k] for k in ("object_name", "thumb_object_name")]
    key = str(uuid4())
    delete = storage.delete_quietly
    with monkeypatch.context() as patch:
        if stop:
            def stopped(*args, **kwargs):
                raise RuntimeError("worker stopped after commit")
            patch.setattr(cleanup, "run", stopped)
            with pytest.raises(RuntimeError, match="worker stopped"):
                change(api, kind, row["id"], key, expected_revision=1)
        else:
            patch.setattr(storage, "delete_quietly", lambda name: False if name == old["thumb_object_name"] else delete(name))
            assert change(api, kind, row["id"], key, expected_revision=1).json()["cleanup"] == "pending"
    assert [p.exists() for p in paths] == [stop, True]
    committed = stored(row["id"])
    if kind == "put":
        assert committed["revision"] == 2
        assert api.get(f"{BASE}/{row['id']}/file", headers=HEADERS).content == PDF
    else:
        assert committed is None
        assert api.get(f"{BASE}/{row['id']}/file", headers=HEADERS).status_code == 404
    status_url = BASE + "/operations/" + key
    assert api.get(status_url, headers=HEADERS).json()["cleanup"] == "pending"
    if resume == "same":
        assert change(api, kind, row["id"], key, expected_revision=1).json()["cleanup"] == "completed"
    else:
        with repo.transaction() as cur:
            cur.execute("UPDATE bowing_objects SET next_attempt_at=NULL WHERE state='delete_pending'")
        if resume == "change":
            assert change(api).status_code == 200
        elif resume == "list":
            assert api.get(BASE, headers=HEADERS).status_code == 200
        else:
            monkeypatch.setenv("APP_ENV", "local")
            args = ["cleanup_sheet_storage", "--organization", "default", "--environment", "local", "--db-name", "local"]
            monkeypatch.setattr("sys.argv", args)
            cleanup_sheet_storage.main()
            report = json.loads(capsys.readouterr().out)
            assert report["mode"] == "dry-run"
            assert report["bowings"] == {"candidates": 2 if stop else 1, "pending": 2 if stop else 1}
            assert [p.exists() for p in paths] == [stop, True]
            monkeypatch.setattr("sys.argv", [*args, "--execute"])
            cleanup_sheet_storage.main()
    assert not any(p.exists() for p in paths)
    assert stored(row["id"]) == committed
    assert api.get(status_url, headers=HEADERS).json()["cleanup"] == "completed"


def test_cleanup_script_preserves_existing_sheet_report(monkeypatch, capsys):
    from scripts import cleanup_sheet_storage
    from src.backend.services import sheet_cleanup_service

    sheet_run = MagicMock(return_value={"files": [{"delete": "old"}, {"keep": "live"}],
                                        "jobs": [1], "records": {"operations": 2}})
    bowing_run = MagicMock(return_value={"candidates": 4, "pending": 3})
    monkeypatch.setattr(sheet_cleanup_service, "run", sheet_run)
    monkeypatch.setattr(cleanup, "run", bowing_run)
    monkeypatch.setenv("APP_ENV", "local")
    monkeypatch.setattr("sys.argv", ["cleanup_sheet_storage", "--organization", "default",
                                     "--environment", "local", "--db-name", "local", "--limit", "7"])
    cleanup_sheet_storage.main()
    assert json.loads(capsys.readouterr().out) == {
        "mode": "dry-run", "files": 2, "files_to_delete": 1, "jobs": 1,
        "records": {"operations": 2}, "bowings": {"candidates": 4, "pending": 3},
    }
    sheet_run.assert_called_once_with(limit=7, execute=False)
    bowing_run.assert_called_once_with(limit=7, execute=False)


@pytest.mark.parametrize("cloud", [True, False])
def test_other_asset_routes_reject_before_io(api, backend_env, monkeypatch, cloud):
    from src.backend import drive_storage
    from src.backend.routers import recordings
    from src.backend.services import album_service, blob_streaming_service, recording_asset_service, recording_upload_service

    row = change(api, content=image_bytes(), name="score.jpg").json()["file"]
    current = stored(row["id"])
    prefix = "sheets/bowings/v1"
    file_names = [current["object_name"], current["thumb_object_name"]]
    names = [prefix, prefix + "/", *file_names]
    for name in [prefix, *file_names]:
        names.extend([name.replace("sheets/", "sheets//", 1), name.replace("sheets/", "sheets/./", 1),
                      "/" + name, name.replace("sheets/", "sheets/example/../", 1), name.replace("/", "\\")])
    local_only_names = []
    if not cloud:
        local_only_names.extend(str(backend_env.UPLOAD_DIR / name) for name in file_names)
        if os.name == "nt":
            local_only_names.extend(name.upper() for name in file_names)
    files = {name: (backend_env.UPLOAD_DIR / name).read_bytes() for name in file_names}
    bucket = MagicMock()
    # A matching synthetic object exists even for the folder itself.
    bucket.blob.return_value.size = 1
    bucket.blob.return_value.exists.return_value = True
    bucket.blob.return_value.updated = None
    bucket.blob.return_value.public_url = "https://example.invalid/recording"
    bucket.blob.return_value.content_type = "audio/mpeg"
    bucket_factory = MagicMock(return_value=bucket)
    monkeypatch.setattr(drive_storage, "storage_bucket_name", lambda: "test-bucket")
    monkeypatch.setattr(drive_storage, "get_storage_bucket", bucket_factory)
    for module in (recordings, blob_streaming_service, album_service, recording_asset_service):
        monkeypatch.setattr(module, "storage_enabled", lambda: cloud)
        monkeypatch.setattr(module, "get_storage_bucket", bucket_factory)
    monkeypatch.setattr(recording_upload_service, "storage_enabled", lambda: cloud)
    complete_recording = MagicMock(wraps=recordings.complete_recording_upload)
    monkeypatch.setattr(recordings, "complete_recording_upload", complete_recording)
    backend_env.save_json_data("recording_metadata", [{"id": 7, "path": "existing.mp3", "duration_seconds": 5}])
    metadata = backend_env.load_json_data("recording_metadata")
    for name in [*names, *local_only_names]:
        source = "google_cloud_storage" if cloud else "local"
        ref = {"object_name" if cloud else "path": name, "source": source}
        record = {**ref, "id": "fake-record", "name": "recording.mp3"}
        backend_env.save_json_data("drive_files", [record])
        before = backend_env.load_json_data("drive_files")
        encoded = "/".join("%2E" * len(segment) if segment in (".", "..") else quote(segment, safe="")
                           for segment in name.split("/"))
        for action in ("play", "download"):
            route = "/api/recordings/" + ("cloud/" if cloud else "") + action + "/"
            result = api.get(route + encoded)
            assert result.status_code == 404 and result.json()["detail"] == "File not found"
        assert api.request("DELETE", "/api/recordings", json=ref, headers=HEADERS).status_code == 404
        for route in ["/api/recordings/download-zip", "/api/recordings/download-zip/info"]:
            assert api.get(route).status_code == 404
        if name in names:
            complete = api.post("/api/drive/upload/complete", headers=HEADERS, json={
                "date": "sheets", "piece": "bowings", "filename": "v1", "object_name": name, "size": 1,
                "duration_seconds": 12})
            assert complete.status_code == 400
            assert complete.json()["detail"] == "Upload metadata does not match the recording path"
        backend_env.save_json_data("albums", [{"id": 1, "photos": [
            {**ref, "id": 1, "uploaded_by_member_id": "1"}]}])
        for suffix in ("", "/thumbnail"):
            result = api.get("/api/albums/1/photos/1" + suffix)
            assert result.status_code == 404 and result.json()["detail"] == "Photo file not found"
        assert api.delete("/api/extra/albums/1/photos/1", headers=HEADERS).status_code == 200
        assert not backend_env.load_json_data("albums")[0]["photos"]
        assert backend_env.load_json_data("drive_files") == before
        assert backend_env.load_json_data("recording_metadata") == metadata
        complete_recording.assert_not_called()
        bucket_factory.assert_not_called()
    for suffix, name in zip(("file", "thumbnail"), file_names, strict=True):
        assert api.get(f"{BASE}/{row['id']}/{suffix}", headers=HEADERS).content == files[name]
    assert change(api, "put", row["id"], expected_revision=1).status_code == 200
    assert change(api, "delete", row["id"], expected_revision=2).status_code == 200


@pytest.mark.parametrize("field", ["object_name", "path"])
def test_album_save_still_accepts_reference_but_delivery_and_removal_protect_file(
    api, backend_env, monkeypatch, field
):
    from src.backend.services import album_service

    row = public_only(change(api, content=image_bytes(), name="bow.jpg"))["file"]
    name = stored(row["id"])["object_name"]
    expected = (backend_env.UPLOAD_DIR / name).read_bytes()
    backend_env.save_json_data("albums", [{"id": 1, "created_by_member_id": 1, "photos": []}])
    bucket = MagicMock()
    monkeypatch.setattr(album_service, "storage_enabled", lambda: field == "object_name")
    monkeypatch.setattr(album_service, "get_storage_bucket", bucket)
    reference = {field: name, "id": 1, "filename": "photo.webp", "uploaded_by_member_id": 1}
    saved = api.put("/api/extra/albums/1", headers=HEADERS, json={"photos": [reference]})
    assert saved.status_code == 200, saved.text
    assert saved.json()["photos"][0][field] == name
    assert backend_env.load_json_data("albums")[0]["photos"][0][field] == name
    for suffix in ("", "/thumbnail"):
        assert api.get("/api/albums/1/photos/1" + suffix).status_code == 404
    assert api.delete("/api/extra/albums/1/photos/1", headers=HEADERS).status_code == 200
    assert backend_env.load_json_data("albums")[0]["photos"] == []
    assert api.get(f"{BASE}/{row['id']}/file", headers=HEADERS).content == expected
    bucket.assert_not_called()


def test_recording_write_destinations(api, backend_env, monkeypatch):
    from src.backend.routers import recordings
    from src.backend.services import recording_upload_service as uploads
    prefix = backend_env.UPLOAD_DIR / "sheets/bowings/v1"
    prefix.mkdir(parents=True)
    sentinel = prefix / "untouched.webp"
    sentinel.write_bytes(b"bowing")
    sessions = []
    mirrors = []

    def session(name, **kwargs):
        sessions.append(name)
        return "https://example.invalid/session"

    def mirror(local_path, practice_date, song_name):
        assert local_path.resolve().is_relative_to(backend_env.CONVERTED_DIR.resolve())
        name = "/".join((practice_date, song_name, Path(local_path).name))
        mirrors.append(name)
        return {"id": name, "source": "google_cloud_storage"}

    monkeypatch.setattr(uploads, "storage_enabled", lambda: True)
    monkeypatch.setattr(uploads, "create_resumable_upload_session", session)
    monkeypatch.setattr(uploads, "upload_file_to_drive", mirror)
    monkeypatch.setattr(recordings, "duration_seconds_for_file", lambda path: None)
    for date, piece, filename, expected in [
        ("sheets", "bowings", "v1", None), ("sheets", "bowings", "v1.mp3", "sheets/bowings/v1.mp3"),
        ("sheets", "bowings/v1", "a.mp3", "sheets/bowings_v1/a.mp3"),
        ("sheets\\bowings", "v1", "a.m4a", "sheets_bowings/v1/a.m4a"),
        ("sheets/..", "bowings\\v1", "b.m4a", "sheets_/bowings_v1/b.m4a")]:
        mirrors.clear()
        sessions.clear()
        fields = dict(date=date, piece=piece)
        code = 200 if expected else 400
        for route in ("/api/convert", "/api/drive/upload"):
            result = api.post(route, headers=HEADERS, data=fields, files={"file": (filename, b"audio")})
            assert result.status_code == code
        started = api.post("/api/drive/upload/session", headers=HEADERS,
                           json={**fields, "filename": filename, "size": 5})
        assert started.status_code == code
        assert mirrors == ([expected] * 2 if expected else [])
        assert sessions == ([expected] if expected else [])
        assert started.json().get("object_name") == expected
        assert list(prefix.iterdir()) == [sentinel] and sentinel.read_bytes() == b"bowing"


@pytest.mark.parametrize("cloud", [True, False])
def test_regular_recording_play_download_zip_and_delete(api, backend_env, monkeypatch, cloud):
    from src.backend.routers import recordings
    from src.backend.services import blob_streaming_service

    name = "sheets/bowings/v10/recording.mp3"
    audio = b"synthetic recording"
    bucket = MagicMock()
    blob = bucket.blob.return_value
    blob.size = len(audio)
    blob.content_type = "audio/mpeg"
    blob.exists.return_value = True
    blob.open.side_effect = lambda mode: io.BytesIO(audio)
    bucket.get_blob.return_value = blob
    for module in (recordings, blob_streaming_service):
        monkeypatch.setattr(module, "storage_enabled", lambda: cloud)
        monkeypatch.setattr(module, "get_storage_bucket", lambda: bucket)
    path = backend_env.UPLOAD_DIR / name
    if not cloud:
        path.parent.mkdir(parents=True)
        path.write_bytes(audio)
    ref = {"object_name" if cloud else "path": name, "source": "google_cloud_storage" if cloud else "local"}
    backend_env.save_json_data("drive_files", [
        {**ref, "id": name, "name": "recording.mp3"},
        {**ref, "id": "protected", "name": "hidden.mp3",
         "object_name" if cloud else "path": "sheets/bowings/v1"},
    ])
    for action in ("play", "download"):
        route = "/api/recordings/" + ("cloud/" if cloud else "") + action + "/" + name
        response = api.get(route)
        assert response.status_code == 200 and response.content == audio
        if action == "download":
            assert response.headers["content-disposition"].startswith("attachment")
        elif cloud:
            segment = api.get(route, headers={"Range": "bytes=2-5"})
            assert segment.status_code == 206 and segment.content == audio[2:6]
            assert segment.headers["content-range"] == f"bytes 2-5/{len(audio)}"
    info = api.get("/api/recordings/download-zip/info")
    assert info.json() == {"file_count": 1, "missing_count": 0, "total_bytes": len(audio)}
    downloaded = api.get("/api/recordings/download-zip")
    assert downloaded.status_code == 200
    with zipfile.ZipFile(io.BytesIO(downloaded.content)) as archive:
        assert archive.namelist() == ["recording.mp3"]
        assert archive.read("recording.mp3") == audio
    deleted = api.request("DELETE", "/api/recordings", json=ref, headers=HEADERS)
    assert deleted.status_code == 200 and deleted.json() == {"message": "Deleted"}
    if cloud:
        assert {item["id"] for item in backend_env.load_json_data("drive_files")} == {"protected"}
        assert all(call.args == (name,) for call in bucket.blob.call_args_list)
        bucket.get_blob.assert_called_once_with(name, timeout=10, retry=None)
        blob.delete.assert_called_once_with()
    else:
        assert not path.exists()
        assert not bucket.mock_calls


def test_regular_direct_upload_completion_registers_recording(api, backend_env, monkeypatch):
    from src.backend import drive_storage
    from src.backend.services import recording_upload_service

    name = "2026-12-01/song/take.mp3"
    url = "https://example.invalid/recording"
    bucket = MagicMock()
    blob = bucket.blob.return_value
    blob.size = 5
    blob.updated = None
    blob.public_url = url
    blob.content_type = "audio/mpeg"
    monkeypatch.setattr(recording_upload_service, "storage_enabled", lambda: True)
    monkeypatch.setattr(drive_storage, "storage_bucket_name", lambda: "test-bucket")
    monkeypatch.setattr(drive_storage, "get_storage_bucket", lambda: bucket)
    fields = dict(object_name=name, filename="take.mp3", date="2026-12-01", piece="song", size=5,
                  duration_seconds=65)
    completed = api.post("/api/drive/upload/complete", headers=HEADERS, json=fields)
    assert completed.status_code == 200
    assert completed.json() == dict(drive_file_id=name, share_link=url, download_url=url,
                                    source="google_cloud_storage", duration_seconds=65,
                                    duration="1:05", message="Uploaded to Google Cloud Storage")
    bucket.blob.assert_called_once_with(name)
    blob.reload.assert_called_once_with()
    [recording] = backend_env.load_json_data("drive_files")
    assert recording.items() >= dict(id=name, object_name=name, name="take.mp3", date="2026-12-01",
                                     piece="song", size=5, source="google_cloud_storage", download_url=url,
                                     duration_seconds=65, duration="1:05").items()
    [metadata] = backend_env.load_json_data("recording_metadata")
    assert metadata.items() >= dict(path=name, duration_seconds=65, duration="1:05").items()


@pytest.mark.parametrize("cloud", [True, False])
def test_regular_album_photo_upload_display_thumbnail_and_delete(api, backend_env, monkeypatch, cloud):
    from google.api_core.exceptions import NotFound
    from src.backend.services import album_service

    objects = {}
    bucket = MagicMock()

    def blob(key):
        def download(**kwargs):
            if key not in objects:
                raise NotFound(key)
            return objects[key]

        return MagicMock(download_as_bytes=download,
                         upload_from_string=lambda data, **kwargs: objects.update({key: data}),
                         delete=lambda **kwargs: objects.pop(key))

    bucket.blob.side_effect = blob
    monkeypatch.setattr(album_service, "storage_enabled", lambda: cloud)
    monkeypatch.setattr(album_service, "get_storage_bucket", lambda: bucket)
    backend_env.save_json_data("albums", [{"id": 1, "photos": []}])
    photo = image_bytes(size=(480, 240))
    uploaded = api.post("/api/extra/albums/1/photos", headers=HEADERS,
                        files={"file": ("normal.jpg", photo, "image/jpeg")})
    assert uploaded.status_code == 200, uploaded.text
    reference = uploaded.json()
    name = reference["object_name" if cloud else "path"]
    url = reference["url"]
    assert api.get(url).content == photo
    thumbnail = api.get(url + "/thumbnail")
    assert thumbnail.status_code == 200 and thumbnail.headers["content-type"] == "image/webp"
    with Image.open(io.BytesIO(thumbnail.content)) as preview:
        assert preview.size == (384, 192)
    deleted = api.delete(f"/api/extra/albums/1/photos/{reference['id']}", headers=HEADERS)
    assert deleted.status_code == 200 and deleted.json() == {"message": "Photo deleted"}
    assert backend_env.load_json_data("albums")[0]["photos"] == []
    assert name not in objects if cloud else not (backend_env.UPLOAD_DIR / name).exists()
    assert api.get(url).status_code == api.get(url + "/thumbnail").status_code == 404


def test_actor_and_organization_isolation(api, backend_env, seed_device_fn):
    key = str(uuid4())
    row = public_only(change(api, key=key, content=image_bytes(), name="bow.jpg"))["file"]
    members = backend_env.load_json_data("members")
    backend_env.save_json_data("members", [*members, {"id": 2, "part": "Violin", "permission": "一般"}])
    seed_device_fn(device_id="second", member_id=2, permission="一般")
    assert api.get(BASE + "/operations/" + key, headers={"X-Device-Id": "second"}).status_code == 404
    other = {**HEADERS, "X-Tenant-Id": "another"}
    assert api.get(f"{BASE}/{row['id']}/file", headers=other).status_code == 403
    assert change(api, "delete", row["id"], headers=other, expected_revision=1).status_code == 403
    # A synced row belonging to another tenant in the same database.
    with repo.transaction() as cur:
        cur.execute("UPDATE bowings SET organization_id='another' WHERE id=%s", (row["id"],))
    assert api.get(BASE, headers=HEADERS).json()["files"] == []
    for suffix in ("file", "thumbnail"):
        assert api.get(f"{BASE}/{row['id']}/{suffix}", headers=HEADERS).status_code == 404
    assert change(api, "put", row["id"], expected_revision=1).status_code == 404
    assert change(api, "delete", row["id"], expected_revision=1).status_code == 404


def test_linked_recording_destination_and_zip_candidate(api, backend_env, monkeypatch):
    from src.backend.services import recording_asset_service

    row_id = change(api, content=image_bytes(), name="score.jpg").json()["file"]["id"]
    target = backend_env.UPLOAD_DIR / stored(row_id)["object_name"]
    link_dir = backend_env.CONVERTED_DIR / "date" / "piece"
    link_dir.parent.mkdir(parents=True)
    try:
        link_dir.symlink_to(target.parent, target_is_directory=True)
    except OSError:
        pytest.skip("Directory symlink creation unavailable")
    for route in ("/api/convert", "/api/drive/upload"):
        assert api.post(route, headers=HEADERS, data={"date": "date", "piece": "piece"},
                        files={"file": ("take.mp3", b"sample")}).status_code == 400
    assert not (target.parent / "take.mp3").exists()
    # A linked audio entry would normally be stat'ed during recording enumeration.
    alias = backend_env.CONVERTED_DIR / "alias.mp3"
    alias.symlink_to(target)
    monkeypatch.setattr(recording_asset_service, "local_recording_metadata",
                        MagicMock(side_effect=AssertionError("protected alias enumerated")))
    assert api.get("/api/recordings/download-zip/info").status_code == 404
    assert api.get("/api/recordings/download-zip").status_code == 404
    assert api.get("/api/recordings/play/converted/alias.mp3").status_code == 404
    assert api.get(f"{BASE}/{row_id}/file", headers=HEADERS).content == target.read_bytes()


def test_missing_key_and_validation(api):
    assert api.post(BASE, headers=HEADERS, data=FIELDS, files={"file": ("p.pdf", PDF)}).status_code == 428
    assert change(api, performance_id=999).status_code == 404
    for fields in [dict(heading="x" * 101), dict(sort_order=-1), dict(piece=" ")]:
        assert change(api, **fields).status_code == 422
    row = change(api, heading="A", sort_order=3).json()["file"]
    assert change(api, "put", row["id"], expected_revision=1).json()["file"]["heading"] == "A"
    cleared = change(api, "put", row["id"], expected_revision=2, heading="", sort_order=0).json()["file"]
    assert cleared["heading"] == "" and cleared["sort_order"] == 0


def test_pixel_limit_and_member_lookup_failure(api, monkeypatch):
    from src.backend.services import bowing_service, member_photo_service
    # Use the same comparison with a small fixture to avoid a 60 MP allocation in CI.
    assert member_photo_service.MAX_PIXELS == 60_000_000
    monkeypatch.setattr(member_photo_service, "MAX_PIXELS", 100)
    assert change(api, content=image_bytes(), name="score.jpg").status_code == 413
    monkeypatch.setattr(bowing_service, "load_local_json_data", MagicMock(side_effect=OSError("unavailable")))
    for path in ("", "/1/file", "/1/thumbnail", "/operations/" + str(uuid4())):
        assert api.get(BASE + path, headers=HEADERS).status_code == 503


def test_disabled_bucket_does_not_reserve_or_fall_back(api, backend_env, monkeypatch):
    from src.backend.services import bowing_service
    row = change(api).json()["file"]
    objects = list((backend_env.UPLOAD_DIR / "sheets").rglob("*.pdf"))
    with repo.transaction() as cur:
        cur.execute("SELECT operation_id FROM bowing_operations")
        before = cur.fetchall()
    with monkeypatch.context() as patch:
        patch.setattr(repo, "local_json_fallback_enabled", lambda: False)
        patch.setattr(bowing_service, "require_viewer", lambda device: {"id": 1, "part": "Violin"})
        patch.setattr(repo, "reserve", MagicMock(side_effect=AssertionError("unexpected reservation")))
        for verb, target in [("post", None), ("put", row["id"])]:
            assert change(api, verb, target, expected_revision=1).status_code == 503
    assert stored(row["id"])["revision"] == 1
    assert list((backend_env.UPLOAD_DIR / "sheets").rglob("*.pdf")) == objects
    assert objects[0].read_bytes() == PDF
    with repo.transaction() as cur:
        cur.execute("SELECT operation_id FROM bowing_operations")
        assert cur.fetchall() == before


def test_part_rechecked_before_publication(api, backend_env, monkeypatch):
    existing = change(api).json()["file"]
    upload = storage.upload_new

    def change_part(name, data, mime):
        upload(name, data, mime)
        member(backend_env, "Viola")

    monkeypatch.setattr(storage, "upload_new", change_part)
    assert change(api, "put", existing["id"], expected_revision=1).status_code == 403
    assert stored(existing["id"])["revision"] == 1
    assert len(list((backend_env.UPLOAD_DIR / "sheets").rglob("*.pdf"))) == 1
    assert api.get(BASE, headers=HEADERS).json()["editable_parts"] == ["Viola"]
    assert change(api, part="Viola").status_code == 200


@pytest.mark.parametrize("member_id,permission,part,birth,legacy,allowed", [
    (1, "一般", "Cello", None, False, True),
    (2, "一般", "Violin", None, False, False),
    (1, "エキストラ", "Violin", None, False, False),
    (1, "一般", "Violin", "2099-01-01T00:00:00Z", False, False),
    (2, "管理者", "Cello", None, False, True),
    (2, "システム管理者", "Cello", None, False, True),
    (1, "一般", "Violin", None, True, False),
    (2, "管理者", "Cello", None, True, True),
    (2, "システム管理者", "Cello", None, True, True),
])
def test_delete_permission_matches_listing(api, backend_env, seed_device_fn, member_id, permission, part,
                                           birth, legacy, allowed):
    row_id = public_only(change(api))["file"]["id"]
    backend_env.save_json_data("members", [{
        "id": member_id, "permission": permission, "part": part, "created_at": birth,
        "system_access_until": "2099-01-01",
    }])
    seed_device_fn(device_id="deleter", member_id=member_id, permission="一般")
    headers = {"X-Device-Id": "deleter"}
    if legacy:
        with repo.transaction() as cur:
            cur.execute("UPDATE bowings SET created_by_member_id=NULL WHERE id=%s", (row_id,))
    assert public_only(api.get(BASE, headers=headers))["files"][0]["can_delete"] is allowed
    key = str(uuid4())
    response = change(api, "delete", row_id, key, headers=headers, expected_revision=1)
    if allowed:
        assert stored(row_id) is None
        assert public_only(change(api, "delete", row_id, key, headers=headers, expected_revision=1)) == public_only(response)
    else:
        assert response.status_code == 403
        assert response.json()["detail"] == "Deletion not permitted"
        assert stored(row_id)["revision"] == 1


def test_delete_permission_precedes_body_key_and_revision_validation(api, backend_env, seed_device_fn):
    row_id = public_only(change(api))["file"]["id"]
    backend_env.save_json_data("members", [
        {"id": 1, "permission": "一般", "part": "Violin"},
        {"id": 2, "permission": "一般", "part": "Violin"},
    ])
    seed_device_fn(device_id="other", member_id=2, permission="管理者")
    for headers, statuses in [
        ({"X-Device-Id": "other"}, [403, 403, 403, 403]),
        (HEADERS, [428, 428, 422, 422]),
        ({}, [401, 401, 401, 401]),
    ]:
        for (body, key), status in zip(
            [('{"expected_revision":1}', None), ('{}', str(uuid4())),
             ('{"expected_revision":"bad"}', str(uuid4())), ('{"expected_revision":', str(uuid4()))],
            statuses, strict=True,
        ):
            request_headers = {**headers, "Content-Type": "application/json"}
            if key:
                request_headers["Idempotency-Key"] = key
            response = api.request("DELETE", f"{BASE}/{row_id}", headers=request_headers, content=body)
            assert response.status_code == status
            assert response.headers["cache-control"] == "no-store"
    assert stored(row_id)["revision"] == 1


def test_hidden_admin_delete_and_replay(api, backend_env, seed_device_fn):
    key = str(uuid4())
    row_id = public_only(change(api, key=key))["file"]["id"]
    seed_device_fn(device_id="hidden-delete", permission="システム管理者")
    devices = backend_env.load_json_data("auth_devices")
    next(device for device in devices if device["device_id"] == "hidden-delete")["hidden_user"] = True
    backend_env.save_json_data("auth_devices", devices)
    headers = {"X-Device-Id": "hidden-delete"}
    for path in ("", f"/{row_id}/file", f"/operations/{key}"):
        assert api.get(BASE + path, headers=headers).status_code == 403
    assert change(api, headers=headers).status_code == 403
    assert change(api, "put", row_id, headers=headers, expected_revision=1).status_code == 403
    seed_device_fn(device_id="missing-admin", member_id=99, permission="システム管理者")
    response = change(api, "delete", row_id, headers={"X-Device-Id": "missing-admin"}, expected_revision=1)
    assert response.status_code == 403
    assert response.json()["detail"] == "Registered member required"
    assert stored(row_id)["revision"] == 1
    delete_key = str(uuid4())
    first = public_only(change(api, "delete", row_id, delete_key, headers=headers, expected_revision=1))
    assert stored(row_id) is None
    assert public_only(change(api, "delete", row_id, delete_key, headers=headers, expected_revision=1)) == first
    with repo.transaction() as cur:
        assert repo.operation(cur, "system:hidden-admin:v1", delete_key, lock=False)["state"] == "succeeded"


def test_replacement_keeps_creator_and_resets_seven_day_new_badge(api, backend_env, seed_device_fn, monkeypatch):
    now = datetime(2026, 12, 16, 0, 0, tzinfo=timezone.utc)
    monkeypatch.setattr(repo, "utc_now", lambda: now)
    row = public_only(change(api))["file"]
    assert stored(row["id"])["created_by_member_id"] == 1

    def listed(headers=HEADERS):
        return public_only(api.get(BASE, headers=headers))["files"][0]

    now += timedelta(days=7)
    assert listed()["is_new"] is True
    now += timedelta(microseconds=1)
    assert listed()["is_new"] is False
    backend_env.save_json_data("members", [
        {"id": 1, "permission": "一般", "part": "Violin"},
        {"id": 2, "permission": "一般", "part": "Violin"},
    ])
    seed_device_fn(device_id="replacer", member_id=2, permission="一般")
    headers = {"X-Device-Id": "replacer"}
    key = str(uuid4())
    replacement = public_only(change(api, "put", row["id"], key, headers=headers, expected_revision=1))["file"]
    assert replacement.keys() == row.keys()
    ledger = public_only(api.get(f"{BASE}/operations/{key}", headers=headers))
    assert ledger["result_body"]["file"] == replacement
    assert stored(row["id"])["created_by_member_id"] == 1
    assert listed(headers) == dict(replacement, can_delete=False, is_new=True)
    assert listed() == dict(replacement, can_delete=True, is_new=True)
