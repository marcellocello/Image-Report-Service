# Image Report Generator Service

Backend service yang menerima upload gambar, memprosesnya via Moondream AI secara async, dan menghasilkan laporan terstruktur per gambar. Dirancang untuk use case inspeksi lapangan, validasi produk, dan ekstraksi informasi visual.

---

## Arsitektur

```
Client
  └── POST /v1/reports (multipart or image_url)
        └── Fastify API
              ├── Auth middleware (X-Api-Key + 5-min cache)
              ├── Rate limiter (100 req/jam per key)
              ├── MinIO (image storage)
              ├── PostgreSQL (reports, keys, logs, cache, webhooks)
              └── BullMQ → Redis
                    └── Worker
                          └── Python Inference Sidecar (Moondream)
```

## Tech Stack

| Layer | Tech |
|---|---|
| API | Node.js + Fastify |
| Queue | BullMQ + Redis |
| Database | PostgreSQL |
| Storage | MinIO |
| Model Runner | Python + Moondream |
| Container | Docker + Docker Compose (fase 5) |

---

## Struktur Folder

```
/
├── apps/
│   ├── api/                    # Fastify API
│   │   └── src/
│   │       ├── server.js
│   │       ├── app.js
│   │       ├── middleware/
│   │       │   └── auth.js
│   │       ├── plugins/
│   │       │   ├── db.js
│   │       │   ├── image.js
│   │       │   ├── minio.js
│   │       │   └── queue.js
│   │       └── routes/
│   │           ├── reports.js
│   │           └── keys.js
│   └── worker/                 # BullMQ Worker
│       └── src/
│           ├── worker.js
│           └── db.js
├── services/
│   └── inference/              # Python + Moondream (fase 4)
├── db/
│   ├── migrate.js
│   └── migrations/
│       └── 001_initial.sql
├── .env.example
└── docker-compose.yml          # fase 5
```

---

## Setup

### Prerequisites

- Node.js >= 20
- PostgreSQL >= 14
- Redis >= 7
- MinIO (atau S3-compatible storage)

### Instalasi

```bash
# Clone & install dependencies
git clone <repo-url>
cd image-report-service

npm install --workspace=apps/api
npm install --workspace=apps/worker

# Copy env
cp .env.example .env
# Edit .env sesuai environment
```

### Environment Variables

Lihat `.env.example` untuk daftar lengkap. Variabel wajib untuk Fase 1:

```env
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/image_report_db
```

Variabel tambahan mulai Fase 2:

```env
REDIS_HOST=localhost
REDIS_PORT=6379
MINIO_ENDPOINT=localhost
MINIO_PORT=9000
MINIO_ACCESS_KEY=minioadmin
MINIO_SECRET_KEY=minioadmin
MINIO_BUCKET=image-reports
```

### Migrasi Database

```bash
# Jalankan dari root project
node db/migrate.js
```

Migration runner otomatis skip file yang sudah diapply. Tracking via tabel `_migrations`.

### Menjalankan API

```bash
# Development (auto-restart)
npm run dev:api

# Production
npm run start --workspace=apps/api
```

API berjalan di `http://localhost:3000` (default).

### Menjalankan Worker

```bash
# Development
npm run dev:worker

# Production
npm run start --workspace=apps/worker
```

Worker concurrency dikontrol via `WORKER_CONCURRENCY` env (default: 3).

---

## API Reference

Semua endpoint (kecuali `/health` dan `POST /v1/keys`) memerlukan header:

```
X-Api-Key: irs_<your-key>
```

### Health Check

```
GET /health
```

Response:
```json
{ "status": "ok", "db": "ok" }
```

---

### API Key Management

#### Buat API Key

```
POST /v1/keys
Content-Type: application/json

{ "name": "my-app" }
```

Response `201`:
```json
{
  "id": "uuid",
  "name": "my-app",
  "key_prefix": "irs_a1b2c3",
  "is_active": true,
  "created_at": "2024-01-01T00:00:00Z",
  "key": "irs_<full-key>"
}
```

> **Simpan `key` sekarang.** Nilai ini tidak bisa diambil ulang.

#### Revoke API Key

```
DELETE /v1/keys/:id
```

Response `204` (no content).

#### Usage Summary

```
GET /v1/keys/:id/usage?from=2024-01-01&to=2024-01-31
```

Response `200`:
```json
{
  "key": { "id": "uuid", "name": "my-app", "key_prefix": "irs_a1b2c3", "is_active": true },
  "usage": {
    "total": 42,
    "by_type": {
      "field_inspection": 20,
      "product_check": 15,
      "document_extract": 5,
      "general": 2
    },
    "from": "2024-01-01",
    "to": "2024-01-31"
  }
}
```

---

### Reports

#### Submit Report

```
POST /v1/reports
```

**Option A — multipart upload:**
```
Content-Type: multipart/form-data

Fields:
  report_type   string (required)  field_inspection | product_check | document_extract | general
  context       string (optional)  teks tambahan untuk pandu analisis
  request_id    string (optional)  untuk idempotency

File:
  image         image/jpeg | image/png | image/webp | image/gif  (max 10MB)
```

**Option B — JSON dengan image URL:**
```
Content-Type: application/json

{
  "report_type": "field_inspection",
  "image_url": "https://example.com/photo.jpg",
  "context": "Foto jalan protokol setelah hujan",
  "request_id": "req-abc-123"
}
```

Response `202` (job queued):
```json
{
  "id": "uuid",
  "report_type": "field_inspection",
  "status": "pending",
  "created_at": "2024-01-01T00:00:00Z"
}
```

Response `200` (cache hit — hasil langsung tersedia):
```json
{
  "id": "uuid",
  "report_type": "field_inspection",
  "status": "done",
  "result": { ... },
  "cached": true
}
```

> Jika `request_id` yang sama dikirim ulang, return `200` dengan data report yang sudah ada (idempotent).

**Report types dan output JSON:**

`field_inspection`:
```json
{
  "summary": "Jalan mengalami kerusakan sedang",
  "severity": "medium",
  "details": "Terdapat lubang berdiameter estimasi 30cm...",
  "recommendations": "Perlu penambalan segera",
  "confidence": "high"
}
```

`product_check`:
```json
{
  "summary": "Produk dalam kondisi baik",
  "condition": "good",
  "details": "Tidak ada kerusakan fisik terlihat...",
  "suitable": true,
  "confidence": "high"
}
```

`document_extract`:
```json
{
  "extracted_text": "...",
  "fields": { "nama": "John Doe", "tanggal": "2024-01-01" },
  "confidence": "medium"
}
```

`general`:
```json
{
  "description": "Gambar menampilkan...",
  "confidence": "high"
}
```

#### Cek Status Report

```
GET /v1/reports/:id
```

Response `200`:
```json
{
  "id": "uuid",
  "report_type": "field_inspection",
  "status": "done",
  "result": { ... },
  "error": null,
  "attempt_count": 1,
  "created_at": "...",
  "updated_at": "..."
}
```

Status lifecycle: `pending` → `processing` → `done` | `failed`

Retry otomatis maks 3x dengan exponential backoff (5s, 25s, 125s).

#### List Reports

```
GET /v1/reports?status=done&report_type=field_inspection&from=2024-01-01&to=2024-01-31&page=1&limit=20
```

Query params (semua opsional):

| Param | Keterangan |
|---|---|
| `status` | Filter by status |
| `report_type` | Filter by type |
| `from` | ISO date, created_at >= |
| `to` | ISO date, created_at <= |
| `page` | Default 1 |
| `limit` | Default 20, max 100 |

Response `200`:
```json
{
  "data": [ { "id": "...", "report_type": "...", "status": "...", "created_at": "..." } ],
  "pagination": { "total": 100, "page": 1, "limit": 20 }
}
```

#### Hapus Report

```
DELETE /v1/reports/:id
```

Menghapus report dan cache entry terkait. Response `204`.

#### Register Webhook

```
POST /v1/reports/:id/webhook
Content-Type: application/json

{
  "url": "https://yourapp.com/webhook",
  "secret": "optional-hmac-secret"
}
```

Response `201`:
```json
{
  "id": "uuid",
  "url": "https://yourapp.com/webhook",
  "status": "pending",
  "created_at": "..."
}
```

Webhook dikirim saat report selesai (`done` atau `failed`). Jika `secret` diset, request akan mengandung header `X-Webhook-Signature` berisi HMAC-SHA256 dari request body.

---

## Error Responses

Semua error menggunakan format:

```json
{ "error": "Pesan error yang deskriptif" }
```

| Status | Keterangan |
|---|---|
| `400` | Request tidak valid (field missing, mime type tidak didukung, dll) |
| `401` | API key tidak ada, tidak valid, atau sudah direvoke |
| `404` | Resource tidak ditemukan |
| `429` | Rate limit terlampaui — header `retry-after` menyertakan waktu reset |
| `502` | Gagal upload ke storage (MinIO tidak reachable) |
| `500` | Internal server error |

---

## Fase Implementasi

| Fase | Status | Deskripsi |
|---|---|---|
| 1 | ✅ Done | API skeleton, DB migrations, auth, rate limit, semua endpoint |
| 2 | ✅ Done | MinIO storage, image hashing, BullMQ queue, worker |
| 3 | 🔜 | Webhook dispatcher, cache invalidation pada DELETE |
| 4 | 🔜 | Python inference sidecar (Moondream) |
| 5 | 🔜 | Dockerfile, docker-compose, structured logging, health checks |

---

## Development Notes

- Auth middleware menyimpan API key lookup di in-memory cache selama 5 menit untuk mengurangi DB query
- Image hashing menggunakan SHA-256 dari buffer — cache hit check terjadi dua kali: di API layer (sebelum enqueue) dan di worker (guard race condition)
- `request_id` bersifat idempotent per API key — submit ulang dengan `request_id` yang sama mengembalikan data report yang sudah ada
- BullMQ job ID sama dengan `reportId` sehingga enqueue ulang untuk report yang sama di-deduplicate otomatis