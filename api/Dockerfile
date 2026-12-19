FROM python:3.12-slim
WORKDIR /srv
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
# Rasterio's manylinux wheel links against Expat at runtime on slim images.
RUN apt-get update \
    && apt-get install -y --no-install-recommends libexpat1 \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt .
# GeoTIFF wheels (notably NumPy) can download slowly in constrained build environments.
RUN pip install --no-cache-dir --retries 10 --timeout 180 -r requirements.txt
COPY app ./app
EXPOSE 8000
# Load the data on first start, then serve.
CMD ["sh", "-c", "python -m app.load --if-empty && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
