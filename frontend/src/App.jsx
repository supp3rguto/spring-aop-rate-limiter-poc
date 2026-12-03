import { useEffect, useState } from 'react';
import {
    callLimitedEndpoint,
    callPublicEndpoint,
    createResource,
    extractRateLimitHeaders,
    formatProblemDetail,
} from './api/rateLimiterClient';
import './App.css';

const PRESET_KEYS = [
    { label: 'Free (10 / 60s)', value: 'augusto-dev-key' },
    { label: 'Pro (1000 / 60s)', value: 'pro-dev-key' },
    { label: 'Invalid key', value: 'invalid-key' },
    { label: 'Empty header', value: '' },
];

function formatResetTime(epochSeconds) {
    if (!epochSeconds) return '—';
    return new Date(epochSeconds * 1000).toLocaleTimeString();
}

function App() {
    const [apiKey, setApiKey] = useState('augusto-dev-key');
    const [resourceName, setResourceName] = useState('report-q4');
    const [quota, setQuota] = useState(null);
    const [retryAfter, setRetryAfter] = useState(0);
    const [loading, setLoading] = useState(false);
    const [logs, setLogs] = useState([]);

    const isCoolingDown = retryAfter > 0;

    useEffect(() => {
        if (!isCoolingDown) return undefined;

        const timer = setInterval(() => {
            setRetryAfter((prev) => (prev <= 1 ? 0 : prev - 1));
        }, 1000);

        return () => clearInterval(timer);
    }, [isCoolingDown]);

    const appendLog = (message, level) => {
        const entry = {
            id: crypto.randomUUID(),
            timestamp: new Date().toLocaleTimeString(),
            message,
            level,
        };
        setLogs((prev) => [entry, ...prev].slice(0, 50));
    };

    const syncQuota = (rateLimit) => {
        if (!rateLimit || rateLimit.limit === null) return;
        setQuota({
            limit: rateLimit.limit,
            remaining: rateLimit.remaining ?? 0,
            resetAt: rateLimit.resetAt,
        });
    };

    const handleSelectKey = (nextKey) => {
        setApiKey(nextKey);
        setQuota(null);
        setRetryAfter(0);
    };

    const executeRequest = async (label, requestFn, formatSuccess) => {
        setLoading(true);
        try {
            const response = await requestFn();
            syncQuota(response.rateLimit);
            setRetryAfter(0);

            const quotaSuffix = response.rateLimit
                ? ` | remaining: ${response.rateLimit.remaining}/${response.rateLimit.limit}`
                : '';
            appendLog(
                `[${response.status}] ${label} — ${formatSuccess(response.data)}${quotaSuffix}`,
                'log-success'
            );
        } catch (error) {
            if (!error.response) {
                appendLog(`[NETWORK] ${label} — ${error.message}`, 'log-error');
                return;
            }

            const { status, data, headers } = error.response;
            const rateLimit = extractRateLimitHeaders(headers);
            syncQuota(rateLimit);

            const detail = formatProblemDetail(data, `Request failed with status ${status}.`);

            if (status === 429) {
                const waitSeconds = rateLimit?.retryAfter ?? data?.retryAfterSeconds ?? 0;
                if (waitSeconds > 0) {
                    setRetryAfter(waitSeconds);
                }
                appendLog(`[429] ${label} — ${detail} | Retry-After: ${waitSeconds}s`, 'log-error');
            } else if (status === 401) {
                appendLog(`[401] ${label} — ${detail}`, 'log-unauthorized');
            } else if (status === 400) {
                appendLog(`[400] ${label} — ${detail} (0 tokens consumed)`, 'log-warning');
            } else {
                appendLog(`[${status}] ${label} — ${detail}`, 'log-error');
            }
        } finally {
            setLoading(false);
        }
    };

    return (
        <main className="app">
            <header className="page-header">
                <h1>Spring AOP Rate Limiter</h1>
                <p>Client console driven by server-side Token Bucket headers and RFC 9457 ProblemDetail responses.</p>
            </header>

            <section className="dashboard">
                <div className="field-group">
                    <label htmlFor="api-key">API Key (X-API-KEY)</label>
                    <input
                        id="api-key"
                        type="text"
                        value={apiKey}
                        onChange={(e) => handleSelectKey(e.target.value)}
                        placeholder="Leave empty to test 401"
                    />
                    <div className="preset-row">
                        {PRESET_KEYS.map((preset) => (
                            <button
                                key={preset.label}
                                type="button"
                                className="btn-secondary"
                                onClick={() => handleSelectKey(preset.value)}
                            >
                                {preset.label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="field-group">
                    <label htmlFor="resource-name">Resource Name (POST /api/resources body)</label>
                    <input
                        id="resource-name"
                        type="text"
                        value={resourceName}
                        onChange={(e) => setResourceName(e.target.value)}
                        placeholder="Leave blank to test 400 validation"
                    />
                </div>

                <div className="controls">
                    <button
                        type="button"
                        disabled={loading}
                        onClick={() =>
                            executeRequest(
                                'GET /api/public',
                                () => callPublicEndpoint(),
                                (data) => data.message
                            )
                        }
                    >
                        GET /api/public (0 tokens)
                    </button>

                    <button
                        type="button"
                        disabled={loading}
                        onClick={() =>
                            executeRequest(
                                'GET /api/limited',
                                () => callLimitedEndpoint(apiKey),
                                (data) => data.message
                            )
                        }
                    >
                        GET /api/limited (1 token)
                    </button>

                    <button
                        type="button"
                        className="btn-heavy"
                        disabled={loading}
                        onClick={() =>
                            executeRequest(
                                'POST /api/resources',
                                () => createResource(apiKey, resourceName),
                                (data) => `Created "${data.name}" (id: ${data.id.slice(0, 8)})`
                            )
                        }
                    >
                        POST /api/resources (5 tokens)
                    </button>
                </div>

                {retryAfter > 0 && (
                    <div className="retry-banner" role="status">
                        Rate limit exceeded — Retry-After: {retryAfter}s (requests still hit the backend so you can observe real 429s)
                    </div>
                )}

                <div className="token-status">
                    <div className="token-meta">
                        <label htmlFor="token-bar">
                            {quota
                                ? `Remaining Tokens: ${quota.remaining} / ${quota.limit}`
                                : 'Remaining Tokens: send a rate-limited request to read server headers'}
                        </label>
                        <span>Full reset: {formatResetTime(quota?.resetAt)}</span>
                    </div>
                    <progress
                        id="token-bar"
                        value={quota ? quota.remaining : 0}
                        max={quota ? quota.limit : 1}
                    />
                </div>
            </section>

            <section className="logs-section">
                <div className="logs-header">
                    <h2>Request Log</h2>
                    <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => setLogs([])}
                        disabled={logs.length === 0}
                    >
                        Clear
                    </button>
                </div>
                <div className="log-container">
                    {logs.length === 0 ? (
                        <div className="log-empty">No requests sent yet.</div>
                    ) : (
                        logs.map((entry) => (
                            <div key={entry.id} className={`log-entry ${entry.level}`}>
                                [{entry.timestamp}] {entry.message}
                            </div>
                        ))
                    )}
                </div>
            </section>
        </main>
    );
}

export default App;