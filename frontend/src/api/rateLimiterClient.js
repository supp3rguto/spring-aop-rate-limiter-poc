import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080/api';

const INSPECTED_HEADERS = [
    { key: 'content-type', label: 'Content-Type' },
    { key: 'x-ratelimit-limit', label: 'X-RateLimit-Limit' },
    { key: 'x-ratelimit-remaining', label: 'X-RateLimit-Remaining' },
    { key: 'x-ratelimit-reset', label: 'X-RateLimit-Reset' },
    { key: 'retry-after', label: 'Retry-After' },
];

const http = axios.create({
    baseURL: API_BASE_URL,
});

function parseIntHeader(headers, name) {
    const raw = headers?.[name.toLowerCase()];
    if (raw === undefined || raw === null || raw === '') {
        return null;
    }
    const parsed = Number.parseInt(String(raw), 10);
    return Number.isFinite(parsed) ? parsed : null;
}

export function extractRateLimitHeaders(headers) {
    const limit = parseIntHeader(headers, 'x-ratelimit-limit');
    const remaining = parseIntHeader(headers, 'x-ratelimit-remaining');
    const resetAt = parseIntHeader(headers, 'x-ratelimit-reset');
    const retryAfter = parseIntHeader(headers, 'retry-after');

    if (limit === null && remaining === null && resetAt === null && retryAfter === null) {
        return null;
    }

    return { limit, remaining, resetAt, retryAfter };
}

function extractInspectedHeaders(headers) {
    if (!headers) return [];

    return INSPECTED_HEADERS
        .map(({ key, label }) => {
            const value = headers[key];
            return value !== undefined && value !== null && value !== ''
                ? { name: label, value: String(value) }
                : null;
        })
        .filter(Boolean);
}

export function formatProblemDetail(data, fallbackMessage) {
    if (!data || typeof data !== 'object') {
        return fallbackMessage;
    }

    const base = data.detail || data.title || fallbackMessage;
    if (data.errors && typeof data.errors === 'object') {
        const fieldDetails = Object.entries(data.errors)
            .map(([field, message]) => `${field}: ${message}`)
            .join('; ');
        return fieldDetails ? `${base} (${fieldDetails})` : base;
    }

    return base;
}

async function sendRequest(requestConfig) {
    const startedAt = performance.now();

    try {
        const response = await http.request(requestConfig);
        return {
            ok: true,
            status: response.status,
            durationMs: Math.round(performance.now() - startedAt),
            data: response.data,
            rateLimit: extractRateLimitHeaders(response.headers),
            headers: extractInspectedHeaders(response.headers),
            networkError: null,
        };
    } catch (error) {
        const durationMs = Math.round(performance.now() - startedAt);
        if (!error.response) {
            return {
                ok: false,
                status: null,
                durationMs,
                data: null,
                rateLimit: null,
                headers: [],
                networkError: error.message || 'Network or CORS error',
            };
        }

        const { status, data, headers } = error.response;
        return {
            ok: false,
            status,
            durationMs,
            data,
            rateLimit: extractRateLimitHeaders(headers),
            headers: extractInspectedHeaders(headers),
            networkError: null,
        };
    }
}

export function callPublicEndpoint() {
    return sendRequest({
        method: 'GET',
        url: '/public',
    });
}

export function callLimitedEndpoint(apiKey) {
    const headers = apiKey ? { 'X-API-KEY': apiKey } : {};
    return sendRequest({
        method: 'GET',
        url: '/limited',
        headers,
    });
}

export function createResource(apiKey, name) {
    const headers = apiKey ? { 'X-API-KEY': apiKey } : {};
    return sendRequest({
        method: 'POST',
        url: '/resources',
        headers,
        data: { name },
    });
}

export async function runConcurrentBurst(apiKey, count = 15) {
    const startedAt = performance.now();
    const responses = await Promise.all(
        Array.from({ length: count }, () => callLimitedEndpoint(apiKey))
    );
    const totalDurationMs = Math.round(performance.now() - startedAt);

    let allowed = 0;
    let rateLimited = 0;
    let unauthorized = 0;
    let otherErrors = 0;
    const remainingSequence = [];

    for (const res of responses) {
        if (res.status === 200) {
            allowed += 1;
            if (res.rateLimit?.remaining !== null && res.rateLimit?.remaining !== undefined) {
                remainingSequence.push(res.rateLimit.remaining);
            }
        } else if (res.status === 429) {
            rateLimited += 1;
        } else if (res.status === 401) {
            unauthorized += 1;
        } else {
            otherErrors += 1;
        }
    }

    remainingSequence.sort((a, b) => b - a);

    const rateLimitedResponses = responses.filter((r) => r.rateLimit && r.rateLimit.limit !== null);
    const latestQuotaResponse = rateLimitedResponses.reduce((lowest, current) => {
        if (!lowest) return current;
        const lowestRem = lowest.rateLimit.remaining ?? Number.MAX_SAFE_INTEGER;
        const currentRem = current.rateLimit.remaining ?? Number.MAX_SAFE_INTEGER;
        return currentRem < lowestRem ? current : lowest;
    }, null);

    const sampleRejection = responses.find((r) => r.status === 429) || null;

    return {
        count,
        totalDurationMs,
        allowed,
        rateLimited,
        unauthorized,
        otherErrors,
        remainingSequence,
        latestQuota: latestQuotaResponse?.rateLimit || null,
        sampleResponse: sampleRejection || latestQuotaResponse || responses[responses.length - 1],
    };
}