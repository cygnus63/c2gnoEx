FROM python:3.12-slim AS backend
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY backend/requirements.txt /tmp/requirements.txt
RUN python -m pip install --no-cache-dir --upgrade pip==26.3 \
    && python -m pip install --no-cache-dir -r /tmp/requirements.txt
COPY backend/ ./backend/
COPY assets/ ./assets/
COPY index.html preview-data.js ./
COPY js/ ./js/
COPY css/ ./css/
COPY admin/ ./admin/
CMD ["python", "-m", "uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-proxy-headers", "--no-server-header"]

FROM nginx:stable-alpine AS nginx
COPY infra/nginx.conf /etc/nginx/templates/default.conf.template
COPY infra/proxy.conf /etc/nginx/templates/archive/proxy.conf.template
COPY infra/tls.conf /etc/nginx/archive-tls.conf
