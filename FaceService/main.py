"""AI Face Recognition Microservice (Provider 2, PoC): FastAPI + InsightFace.

Stateless: photos and embeddings live in RAM for one request and are never written to a disk, database or log.
The student's phone keeps the embedding as a "template", sealed (AES-GCM) with a key only this service has.
"""
import base64
import binascii
import logging
import os
import threading
from contextlib import asynccontextmanager

# Read by OpenCV on import: a tiny file must not unpack into a huge image.
os.environ.setdefault("OPENCV_IO_MAX_IMAGE_PIXELS", str(4096 * 4096))

import cv2
import numpy as np
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

MODEL_DIR = os.environ.get("FACE_MODEL_DIR", "/models/buffalo_l")
MODEL_NAME = os.path.basename(MODEL_DIR)
# Cosine similarity from which two faces count as one person.
# shortcut: a starting value, not calibrated; set it from evaluate.py on volunteers' photos before trusting a result.
THRESHOLD = float(os.environ.get("FACE_THRESHOLD", "0.4"))
# Live score (0 to 1) from which a face counts as a real person, not a printed or on-screen photo.
# InsightFace presets: 0.80 relaxed, 0.95 standard, 0.99 strict. Choose it with tests on real phones.
LIVENESS_THRESHOLD = float(os.environ.get("FACE_LIVENESS_THRESHOLD", "0.95"))
NONCE_BYTES = 12
# Photos processed at once; the others wait. Without it, 40 requests together used over 2 GB and the container was killed.
SLOTS = threading.Semaphore(4)


log = logging.getLogger("uvicorn.error")


class FaceError(Exception):
    """A refused request: replied as 422 { error: CODE }."""


def load_key(text: str | None) -> AESGCM:
    key = base64.urlsafe_b64decode((text or "") + "==")
    if len(key) != 32:
        raise ValueError("FACE_TEMPLATE_KEY must be 32 random bytes in base64url (see .env.example)")
    return AESGCM(key)


# Student ID and model are authenticated with the template: another student's one, or one from another model, is refused.
# v2: enrolled with the liveness check. A v1 template may come from a photo of a photo, so it is refused too.
def associated_data(student_id: str) -> bytes:
    return f"cams-face-v2|{MODEL_NAME}|{student_id}".encode()


def seal(key: AESGCM, student_id: str, embedding: np.ndarray) -> str:
    nonce = os.urandom(NONCE_BYTES)
    sealed = key.encrypt(nonce, embedding.astype("<f4").tobytes(), associated_data(student_id))
    return base64.b64encode(nonce + sealed).decode()


def unseal(key: AESGCM, student_id: str, template: str) -> np.ndarray:
    try:
        raw = base64.b64decode(template, validate=True)
        return np.frombuffer(key.decrypt(raw[:NONCE_BYTES], raw[NONCE_BYTES:], associated_data(student_id)), "<f4")
    except (binascii.Error, ValueError, InvalidTag):
        raise FaceError("INVALID_TEMPLATE") from None


def decode_image(image: str) -> np.ndarray:
    try:
        pixels = cv2.imdecode(np.frombuffer(base64.b64decode(image, validate=True), np.uint8), cv2.IMREAD_COLOR)
    except (binascii.Error, ValueError, cv2.error):
        pixels = None
    if pixels is None:
        raise FaceError("INVALID_IMAGE")
    return pixels


class Engine:
    """SCRFD finds the face, the liveness addon refuses a photo of a photo, ArcFace makes a unit-length embedding.

    Replace this class to change the models.
    """

    def __init__(self):
        from insightface.app import FaceAnalysis

        self.analysis = FaceAnalysis(
            name=MODEL_DIR,
            root=os.path.dirname(MODEL_DIR),  # the addon is read from <root>/addons/liveness.onnx
            allowed_modules=["detection", "recognition"],
            addons=["liveness"],
            liveness_threshold=LIVENESS_THRESHOLD,
            providers=["CPUExecutionProvider"],
        )
        self.analysis.prepare(ctx_id=-1)  # default sizes 128 and 640: a close selfie and a face farther away

    def embed(self, pixels: np.ndarray) -> np.ndarray:
        faces = self.analysis.get(pixels)
        if len(faces) != 1:
            raise FaceError("MULTIPLE_FACES" if faces else "NO_FACE")
        # is_live is None when the face is too close to the edge to judge; only True has an embedding.
        liveness = faces[0].liveness
        log.info("liveness score %s", liveness["live_score"])  # to choose the threshold; no student ID, no face data
        if liveness["is_live"] is not True:
            raise FaceError("FACE_TOO_CLOSE" if liveness["is_live"] is None else "NOT_LIVE")
        return faces[0].normed_embedding


def embed_photo(image: str) -> np.ndarray:
    with SLOTS:
        return app.state.engine.embed(decode_image(image))


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.key = load_key(os.environ.get("FACE_TEMPLATE_KEY"))
    app.state.engine = Engine()
    yield


app = FastAPI(title="CAMS Face Recognition (Provider 2, PoC)", lifespan=lifespan)


@app.exception_handler(FaceError)
async def face_error(_request: Request, error: FaceError):
    return JSONResponse({"error": str(error)}, 422)


# FastAPI's own reply repeats the input, which here is the student's photo.
@app.exception_handler(RequestValidationError)
async def invalid_request(_request: Request, _error: RequestValidationError):
    return JSONResponse({"error": "INVALID_REQUEST"}, 422)


class EnrollRequest(BaseModel):
    student_id: str = Field(pattern=r"^\d{10}$")
    image: str  # base64 JPEG or PNG


class VerifyRequest(EnrollRequest):
    template: str


@app.get("/health")
def health():
    return {"status": "ok", "model": MODEL_NAME}


@app.post("/v1/enroll")
def enroll(body: EnrollRequest):
    return {"template": seal(app.state.key, body.student_id, embed_photo(body.image))}


@app.post("/v1/verify")
def verify(body: VerifyRequest):
    enrolled = unseal(app.state.key, body.student_id, body.template)
    score = float(np.dot(enrolled, embed_photo(body.image)))
    return {"match": score >= THRESHOLD, "score": round(score, 4)}
