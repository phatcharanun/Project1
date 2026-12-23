"""Runs without the InsightFace model: a fake engine turns the top-left pixel into an embedding."""
import base64
import os
from types import SimpleNamespace

import main  # before cv2, as in production: it sets the image size limit that OpenCV reads on import

import cv2
import numpy as np
import pytest
from fastapi.testclient import TestClient

KEY = base64.urlsafe_b64encode(bytes(range(32))).decode().rstrip("=")
ALICE, BOB = "6610301001", "6610301002"


class FakeEngine:
    def embed(self, pixels):
        color = pixels[0, 0].astype("f4")
        if not color.any():
            raise main.FaceError("NO_FACE")
        return color / np.linalg.norm(color)


def photo(*bgr, size=8):
    return base64.b64encode(cv2.imencode(".png", np.full((size, size, 3), bgr, np.uint8))[1]).decode()


RED, BLUE, BLACK = photo(0, 0, 255), photo(255, 0, 0), photo(0, 0, 0)


@pytest.fixture
def post(monkeypatch):
    monkeypatch.setenv("FACE_TEMPLATE_KEY", KEY)
    monkeypatch.setattr(main, "Engine", FakeEngine)
    with TestClient(main.app) as client:
        yield lambda path, **body: client.post(path, json=body)


def enroll(post, student=ALICE, image=RED):
    return post("/v1/enroll", student_id=student, image=image).json()["template"]


def test_matches_the_same_face_and_refuses_another(post):
    template = enroll(post)
    assert post("/v1/verify", student_id=ALICE, image=RED, template=template).json() == {"match": True, "score": 1.0}
    assert post("/v1/verify", student_id=ALICE, image=BLUE, template=template).json() == {"match": False, "score": 0.0}


def test_template_is_encrypted_and_bound_to_the_student(post):
    template = enroll(post)
    assert np.array([0, 0, 1], "<f4").tobytes() not in base64.b64decode(template)
    raw = bytearray(base64.b64decode(template))
    raw[-1] ^= 1
    for student, bad in [(BOB, template), (ALICE, base64.b64encode(raw).decode()), (ALICE, ""), (ALICE, "ไทย")]:
        reply = post("/v1/verify", student_id=student, image=RED, template=bad)
        assert (reply.status_code, reply.json()) == (422, {"error": "INVALID_TEMPLATE"})


def test_bad_input_gets_a_code_and_never_the_photo_back(post):
    for image, code in [("not base64!", "INVALID_IMAGE"), ("", "INVALID_IMAGE"), (BLACK, "NO_FACE"),
                        (photo(0, 0, 255, size=5000), "INVALID_IMAGE")]:
        reply = post("/v1/enroll", student_id=ALICE, image=image)
        assert (reply.status_code, reply.json()) == (422, {"error": code})
    reply = post("/v1/enroll", student_id="x", image=RED)
    assert (reply.status_code, reply.json()) == (422, {"error": "INVALID_REQUEST"})


def test_only_one_live_face_gets_an_embedding():
    def face(is_live):
        return SimpleNamespace(liveness={"is_live": is_live, "live_score": None}, normed_embedding="embedding")

    engine = object.__new__(main.Engine)
    for faces, code in [([], "NO_FACE"), ([face(True)] * 2, "MULTIPLE_FACES"), ([face(False)], "NOT_LIVE"),
                        ([face(None)], "FACE_TOO_CLOSE")]:
        engine.analysis = SimpleNamespace(get=lambda _pixels, faces=faces: faces)
        with pytest.raises(main.FaceError, match=code):
            engine.embed(None)
    engine.analysis = SimpleNamespace(get=lambda _pixels: [face(True)])
    assert engine.embed(None) == "embedding"


def test_refuses_to_start_without_a_real_key():
    for key in [None, "", "c2hvcnQ"]:
        with pytest.raises(ValueError):
            main.load_key(key)


# The container's file system is read-only too (docker-compose.face.yml).
def test_a_request_writes_no_file(post, monkeypatch, tmp_path):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("TMPDIR", str(tmp_path))
    enroll(post)
    assert os.listdir(tmp_path) == []
