# InsightFace buffalo_l, fixed by checksum. The pretrained models are for non-commercial research only.
FROM python:3.12-slim AS model
ADD --checksum=sha256:80ffe37d8a5940d59a7384c201a2a38d4741f2f3c51eef46ebb28218a7b0ca2f \
    https://github.com/deepinsight/insightface/releases/download/v0.7/buffalo_l.zip /tmp/buffalo_l.zip
# Liveness: refuses a photo of a photo. The checksum is the one insightface 2.2 expects.
ADD --checksum=sha256:87a9ac1dbb16a61eec212957e5095e62a8769c1e188af9b0198f253302c4afdb --chmod=755 \
    https://github.com/deepinsight/insightface-model-addons/releases/download/addons/liveness.onnx /models/addons/liveness.onnx
# Detection and recognition only: no age, gender or 3D landmark model.
RUN python -c "import zipfile; zipfile.ZipFile('/tmp/buffalo_l.zip').extractall('/models/buffalo_l', ['det_10g.onnx', 'w600k_r50.onnx'])"

FROM python:3.12-slim AS base
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_ROOT_USER_ACTION=ignore PIP_DISABLE_PIP_VERSION_CHECK=1
WORKDIR /app
COPY requirements.txt ./
# insightface asks for opencv-python, which needs X11 libraries: the headless build is the same module without them.
RUN pip install -r requirements.txt \
    && pip uninstall -y opencv-python \
    && pip install opencv-python-headless==5.1.0.95
COPY main.py evaluate.py ./

# docker build --target test FaceService
FROM base AS test
COPY requirements-dev.txt test_main.py ./
RUN pip install -r requirements-dev.txt && python -m pytest -q -p no:cacheprovider

FROM base
COPY --from=model /models /models
USER nobody
EXPOSE 8000
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
