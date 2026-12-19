FROM python:3.12-slim
WORKDIR /srv
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements.txt .
COPY wheelhouse/ /wheelhouse/
# Prefer a complete local wheelhouse for offline/reliable builds; otherwise fetch with retries.
RUN if find /wheelhouse -maxdepth 1 -name '*.whl' -print -quit | grep -q .; then \
      pip install --no-cache-dir --no-index --find-links=/wheelhouse -r requirements.txt || \
      (echo 'Local wheelhouse is incomplete; retrying from package index.' >&2 && \
       pip install --no-cache-dir --retries 10 --timeout 180 -r requirements.txt); \
    else \
      pip install --no-cache-dir --retries 10 --timeout 180 -r requirements.txt; \
    fi
COPY app ./app
EXPOSE 8000
# Load the data on first start, then serve.
CMD ["sh", "-c", "python -m app.load --if-empty && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
