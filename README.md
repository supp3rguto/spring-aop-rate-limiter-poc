# spring-aop-rate-limiter-poc

Application-level **API Rate Limiter** built with Java 21, Spring Boot, Spring AOP, and MySQL, paired with a React/Vite API console for inspecting server-side quotas and concurrent bursts.

Instead of delegating traffic control to an external API gateway, this project implements rate limiting directly inside the service layer to practice cross-cutting request interception, database-level concurrency control, continuous Token Bucket math, caching, and standard HTTP rate-limit contracts.

## Core engineering concepts

Each layer of the project addresses a specific concurrency, persistence, caching, or HTTP contract problem:

- **Declarative interception (`Spring AOP` + `@Around`):** endpoints opt into rate limiting through a custom `@RateLimited(endpointName = ...)` annotation. `RateLimiterAspect` intercepts calls before controller execution, writes quota headers to allowed responses, and aborts execution when tokens are exhausted without mixing throttling logic into business methods.
- **Database-level concurrency control (`Pessimistic Write Lock`):** `ApiKeyRepository.findByIdForUpdate` acquires a row-level lock (`SELECT ... FOR UPDATE`) on `api_keys` inside a transaction to eliminate lost updates under concurrent bursts from the same client.
- **Continuous Token Bucket algorithm:** tokens refill proportionally to elapsed time (`elapsedMs * capacity / refillPeriodMs`), preserving fractional elapsed time across requests rather than resetting in fixed blocks. Rejected requests (`429`) do not mutate the entity or write to the database.
- **In-memory metadata caching (`Spring Cache` + `Caffeine`):** `EndpointCostService` caches `endpoint_costs` lookups (including the fallback default cost of `1`) with configurable max size and TTL, avoiding redundant database reads on every request and preventing cache penetration for unmapped endpoints.
- **Deterministic time abstraction (`java.time.Clock`):** system time is injected as a UTC Spring bean instead of calling `System.currentTimeMillis()` directly, enabling deterministic refill and retry-window tests without `Thread.sleep`.
- **Weighted endpoints and tiered plans:** rate limits are driven by relational tables (`plans`, `api_keys`, `endpoint_costs`), allowing different endpoints to consume different token weights per request (`1` token for reads, `5` tokens for resource creation).
- **Standard HTTP contract and error handling:** exposes `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `Retry-After` headers (whitelisted via CORS `exposedHeaders`), validates payloads with Bean Validation (`@Valid`), and returns structured RFC 9457 `ProblemDetail` (`application/problem+json`) responses for `400`, `401`, and `429`.
- **Reproducible schema, tests, and CI:** MySQL 8.4 runs via Docker Compose for local development, schema evolution is managed by Flyway (`V1`, `V2`) with Hibernate `ddl-auto=validate` and `open-in-view=false`, and the automated test suite runs against real MySQL containers via Testcontainers both locally and in GitHub Actions.

## Stack and tools

- **Backend:** Java `21`, Spring Boot `3.5.7` (Maven Wrapper `./mvnw`), Spring Web, Spring AOP, Spring Data JPA, Spring Validation, Spring Cache + Caffeine
- **Database & Migrations:** MySQL `8.4` (Docker Compose) and Flyway
- **Testing & CI:** JUnit 5, Mockito, AssertJ, MockMvc, Testcontainers (`mysql:8.4`), GitHub Actions
- **Frontend:** React `19`, Vite `7`, Axios, ESLint

## Project structure

```text
spring-aop-rate-limiter-poc/
├── .github/
│   └── workflows/
│       └── ci.yml                                        # GitHub Actions pipeline running ./mvnw verify with Testcontainers
├── docker-compose.yml                                    # Local MySQL 8.4 container with healthcheck and persistent volume
├── README.md
├── backend/
│   ├── mvnw                                              # Maven Wrapper (no global Maven install required)
│   ├── pom.xml
│   └── src/
│       ├── main/
│       │   ├── java/com/backend/ratelimiter/
│       │   │   ├── RateLimiterApplication.java           # Spring Boot entrypoint
│       │   │   ├── aop/
│       │   │   │   ├── RateLimited.java                  # Custom method-level annotation with endpointName
│       │   │   │   ├── RateLimitHeaders.java             # Standard X-RateLimit-* and Retry-After header helpers
│       │   │   │   └── RateLimiterAspect.java            # @Around aspect validating X-API-KEY and enforcing quotas
│       │   │   ├── config/
│       │   │   │   ├── CacheConfig.java                  # Caffeine CacheManager with configurable max size and TTL
│       │   │   │   ├── ClockConfig.java                  # Injectable UTC Clock bean
│       │   │   │   └── WebConfig.java                    # Configurable CORS origins and exposed rate-limit headers
│       │   │   ├── controller/
│       │   │   │   ├── ApiController.java                # Public, limited, and weighted POST /api/resources endpoints
│       │   │   │   └── dto/
│       │   │   │       ├── ApiMessageResponse.java       # Standard JSON message payload
│       │   │   │       ├── CreateResourceRequest.java    # Validated request body (@NotBlank, @Size)
│       │   │   │       └── ResourceResponse.java         # Created resource response payload
│       │   │   ├── exception/
│       │   │   │   ├── ApiKeyInvalidException.java       # Missing or unknown API key (401)
│       │   │   │   ├── RateLimitException.java           # Quota exhausted carrying RateLimitResult metadata (429)
│       │   │   │   └── GlobalExceptionHandler.java       # RFC 9457 ProblemDetail mapping for 400, 401, and 429
│       │   │   ├── model/
│       │   │   │   ├── ApiKey.java                       # API key state (tokens, lastRefillTimestamp, LAZY Plan)
│       │   │   │   ├── EndpointCost.java                 # Per-endpoint token weight
│       │   │   │   └── Plan.java                         # Bucket capacity and refill period
│       │   │   ├── repository/
│       │   │   │   ├── ApiKeyRepository.java             # Pessimistic write lock query (findByIdForUpdate)
│       │   │   │   ├── EndpointCostRepository.java       # Lookup by endpointName
│       │   │   │   └── PlanRepository.java
│       │   │   └── service/
│       │   │       ├── EndpointCostService.java          # Dedicated @Cacheable service for endpoint cost resolution
│       │   │       ├── RateLimitResult.java              # Immutable decision record (allowed, limit, remaining, reset, retryAfter)
│       │   │       └── RateLimitingService.java          # Transactional Token Bucket engine
│       │   └── resources/
│       │       ├── application.properties                # Env-var driven datasource, Flyway, JPA, CORS, and cache settings
│       │       └── db/migration/
│       │           ├── V1__create_schema.sql             # Schema for plans, api_keys, and endpoint_costs
│       │           └── V2__seed_initial_data.sql         # Dev plans (Free, Pro), API keys, and endpoint costs
│       └── test/
│           └── java/com/backend/ratelimiter/
│               ├── AbstractIntegrationTest.java          # Shared Spring Boot + MockMvc + Testcontainers base class
│               ├── RateLimiterApplicationTests.java      # Application context smoke test
│               ├── RateLimiterConcurrencyTest.java       # Multi-threaded burst tests proving zero lost updates
│               ├── RateLimiterIntegrationTest.java       # End-to-end HTTP, AOP, CORS, header, and ProblemDetail tests
│               ├── TestcontainersConfiguration.java      # Shared MySQL 8.4 @ServiceConnection container bean
│               └── service/
│                   ├── EndpointCostServiceCacheTest.java # Spring proxy cache hit, fallback caching, and eviction tests
│                   └── RateLimitingServiceTest.java      # Deterministic unit tests using a controllable Clock
└── frontend/
    ├── index.html
    ├── package.json
    └── src/
        ├── api/
        │   └── rateLimiterClient.js                      # Axios client, header extractor, ProblemDetail formatter, and burst runner
        ├── App.jsx                                       # API Console with quota bar, response inspector, request log, and 15x burst test
        └── App.css

```

## Architectural notes and trade-offs

**MySQL `SELECT ... FOR UPDATE` vs. Redis + Lua:**
Persisting token state in MySQL with row-level pessimistic locking guarantees strict consistency across concurrent requests without adding a second stateful infrastructure component. The trade-off is higher per-request latency and lower peak throughput compared to an in-memory store like Redis running atomic Lua scripts. For a high-throughput distributed edge gateway, Redis (or an edge proxy) is the standard choice; for a self-contained service with low-to-moderate RPS and relational billing plans, transactional row locking keeps consistency simple and auditable.

**Avoiding lock contention on `plans`:**
`ApiKey.plan` uses `FetchType.LAZY` and `findByIdForUpdate` deliberately omits `JOIN FETCH k.plan`. In MySQL InnoDB, combining `JOIN` with `FOR UPDATE` locks the referenced row in `plans` as well, which would serialize unrelated clients sharing the same tier (for example, all `Free` users). Locking only `api_keys` serializes concurrent requests for the same key while keeping different clients parallel.

**Dedicated `EndpointCostService` for Caffeine caching:**
`@Cacheable` lives in a separate Spring bean (`EndpointCostService`) rather than inside `RateLimitingService` to avoid Spring AOP self-invocation, where internal `this.method()` calls bypass the cache proxy. Because `getTokenCost` returns an `int` (including the fallback cost of `1`), unmapped endpoint names are cached until TTL expiration (`300s` by default). The trade-off is eventual consistency: manual database edits to `endpoint_costs` take effect after TTL expiration or explicit cache eviction.

**Spring AOP vs. Servlet Filter / API Gateway:**
Using an `@Around` aspect keeps rate-limit configuration close to controller methods via `@RateLimited`. Because Spring MVC resolves and validates `@Valid @RequestBody` arguments before invoking the controller proxy, invalid payloads return `400 Bad Request` without consuming user tokens. If the requirement were to throttle abusive invalid payloads before JSON deserialization, enforcement would need to move up to a `OncePerRequestFilter` or an API gateway.

## Running locally

### Prerequisites

* Java `21` (`java -version`)
* Docker Engine and Docker Compose (`docker compose version`)
* Node.js `20+` and `npm` (for the React/Vite console)
* `curl` (optional, for manual HTTP inspection)

### Backend and MySQL

1. Clone the repository and start MySQL:

```bash
git clone [https://github.com/supp3rguto/spring-aop-rate-limiter-poc.git](https://github.com/supp3rguto/spring-aop-rate-limiter-poc.git)
cd spring-aop-rate-limiter-poc
docker compose up -d
docker compose ps

```

Wait until `ratelimiter-mysql` reports `healthy`.

2. Start the Spring Boot backend (Flyway applies `V1` and `V2` automatically on startup):

```bash
cd backend
./mvnw spring-boot:run

```

Configuration can be overridden via environment variables: `SERVER_PORT`, `DB_URL`, `DB_USER`, `DB_PASSWORD`, `CORS_ALLOWED_ORIGINS`, `ENDPOINT_COST_CACHE_MAX_SIZE`, and `ENDPOINT_COST_CACHE_TTL_SECONDS`.

### Frontend API Console

With the backend running on `http://localhost:8080`, open a second terminal and start Vite:

```bash
cd frontend
npm install
npm run dev

```

Open `http://localhost:5173`. The console reads real server headers (`X-RateLimit-*` and `Retry-After`) without client-side throttling, inspects formatted JSON and `ProblemDetail` payloads, tracks per-request latency, and includes a **Fire 15x Burst** button to trigger concurrent requests directly from the browser. The API base URL can be overridden via `VITE_API_URL`.

### Running the automated test suite

Tests are self-contained: Testcontainers starts an ephemeral `mysql:8.4` container automatically, so `docker compose` does not need to be running.

```bash
cd backend
./mvnw --batch-mode --no-transfer-progress verify

```

Test coverage across the 18 automated tests:

* `RateLimitingServiceTest` (`6` tests): deterministic Token Bucket math with a controllable `Clock` (bucket initialization, fractional time preservation, full window refill, `Retry-After` calculation, zero mutation on `429`, cost exceeding capacity, unknown API key).
* `EndpointCostServiceCacheTest` (`3` tests): Caffeine proxy cache hit, default fallback caching, and cache eviction.
* `RateLimiterApplicationTests` (`1` test): Spring context boot with Flyway and `ddl-auto=validate`.
* `RateLimiterIntegrationTest` (`6` tests): end-to-end HTTP, AOP, CORS `exposedHeaders`, `X-RateLimit-*` headers, `400` validation without token consumption, `401`, and `429` RFC 9457 `ProblemDetail`.
* `RateLimiterConcurrencyTest` (`2` tests): multi-threaded `CountDownLatch` bursts against real MySQL (`25` parallel calls for cost `1` and `10` parallel calls for cost `5`) asserting exact accepted/rejected counts and unique remaining-token sequences (`9..0` and `5, 0`).

Frontend static checks and production build:

```bash
cd frontend
npm run lint
npm run build

```

### Seeded development API keys

| API Key | Plan | Bucket Capacity | Refill Window |
| --- | --- | --- | --- |
| `augusto-dev-key` | `Free` | `10` tokens | `60` seconds (`1` token every `6s`) |
| `pro-dev-key` | `Pro` | `1000` tokens | `60` seconds |

### Manual concurrency check via `curl`

Reset the `Free` key to full capacity and fire 15 concurrent requests against `/api/limited`:

```bash
docker exec -i ratelimiter-mysql mysql -u ratelimiter -pratelimiter_dev ratelimit_db \
  -e "UPDATE api_keys SET tokens = 10, last_refill_timestamp = 0 WHERE api_key = 'augusto-dev-key';"

seq 1 15 | xargs -P 15 -I {} curl -s -o /dev/null -w "%{http_code}\n" \
  -H "X-API-KEY: augusto-dev-key" http://localhost:8080/api/limited | sort | uniq -c

```

Expected output:

```text
     10 200
      5 429

```

## Endpoints and HTTP contract

| Method | Path | Header Required | Endpoint Name | Token Cost | Success Status |
| --- | --- | --- | --- | --- | --- |
| `GET` | `/api/public` | None | — | `0` | `200 OK` |
| `GET` | `/api/limited` | `X-API-KEY` | `get_limited_data` | `1` | `200 OK` |
| `POST` | `/api/resources` | `X-API-KEY` | `create_resource` | `5` | `201 Created` |

### Rate-limit response headers

* `X-RateLimit-Limit`: total bucket capacity for the key's plan.
* `X-RateLimit-Remaining`: remaining tokens after evaluating the request.
* `X-RateLimit-Reset`: estimated Unix epoch timestamp (in seconds) when the bucket reaches full capacity.
* `Retry-After`: minimum wait time in seconds before enough tokens are available (returned on `429`).

### Examples with `curl`

```bash
# 200 OK — public endpoint (no rate-limit headers)
curl -i http://localhost:8080/api/public

# 401 Unauthorized — missing X-API-KEY (application/problem+json)
curl -i http://localhost:8080/api/limited

# 400 Bad Request — invalid payload (does not consume tokens)
curl -i -X POST http://localhost:8080/api/resources \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: augusto-dev-key" \
  -d '{"name": "   "}'

# 201 Created — consumes 5 tokens (returns X-RateLimit-Limit, Remaining, Reset)
curl -i -X POST http://localhost:8080/api/resources \
  -H "Content-Type: application/json" \
  -H "X-API-KEY: augusto-dev-key" \
  -d '{"name": "report-q4"}'

# 429 Too Many Requests — quota exhausted (returns Retry-After + ProblemDetail)
curl -i -H "X-API-KEY: augusto-dev-key" http://localhost:8080/api/limited

```

## Author

Augusto Ortigoso Barbosa

* GitHub: https://github.com/supp3rguto
* LinkedIn: https://www.linkedin.com/in/augusto-barbosa-769602194
