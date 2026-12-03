import axios from 'axios';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:8080/api';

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

export async function callPublicEndpoint() {
    const response = await http.get('/public');
    return {
        status: response.status,
        data: response.data,
        rateLimit: extractRateLimitHeaders(response.headers),
    };
}

export async function callLimitedEndpoint(apiKey) {
    const headers = apiKey ? { 'X-API-KEY': apiKey } : {};
    const response = await http.get('/limited', { headers });
    return {
        status: response.status,
        data: response.data,
        rateLimit: extractRateLimitHeaders(response.headers),
    };
}

export async function createResource(apiKey, name) {
    const headers = apiKey ? { 'X-API-KEY': apiKey } : {};
    const response = await http.post('/resources', { name }, { headers });
    return {
        status: response.status,
        data: response.data,
        rateLimit: extractRateLimitHeaders(response.headers),
    };
}