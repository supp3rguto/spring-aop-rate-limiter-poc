import { useEffect, useState } from 'react';
import {
    callLimitedEndpoint,
    callPublicEndpoint,
    createResource,
    formatProblemDetail,
    runConcurrentBurst,
} from './api/rateLimiterClient';
import './App.css';

const PRESET_KEYS = [
    { label: 'Free (10 / 60s)', value: 'augusto-dev-key' },
    { label: 'Pro (1000 / 60s)', value: 'pro-dev-key' },
    { label: 'Invalid key', value: 'invalid-key' },
    { label: 'Empty header', value: '' },
];

const BURST_SIZE = 15;

function formatResetTime(epochSeconds) {
    if (!epochSeconds) return '—';
    return new Date(epochSeconds * 1000).toLocaleTimeString();
}

function getStatusTone(status) {
    if (status >= 200 && status < 300) return 'status-ok';
    if (status === 400) return 'status-bad-request';
    if (status === 401) return 'status-unauthorized';
    if (status === 429) return 'status-throttled';
    return 'status-error';
}

function getQuotaTone(quota) {
    if (!quota || quota.limit <= 0) return 'quota-idle';
    const ratio = quota.remaining / quota.limit;
    if (ratio <= 0) return 'quota-empty';
    if (ratio <= 0.3) return 'quota-low';
    return 'quota-healthy';
}

function App() {
    const [apiKey, setApiKey] = useState('augusto-dev-key');
    const [resourceName, setResourceName] = useState('report-q4');
    const [quota, setQuota] = useState(null);
    const [retryAfter, setRetryAfter] = useState(0);
    const [loading, setLoading] = useState(false);
    const [burstSummary, setBurstSummary] = useState(null);
    const [logs, setLogs] = useState([]);
    const [selectedLogId, setSelectedLogId] = useState(null);

    const isCoolingDown = retryAfter > 0;

    useEffect(() => {
        if (!isCoolingDown) return undefined;

        const timer = setInterval(() => {
            setRetryAfter((prev) => (prev <= 1 ? 0 : prev - 1));
        }, 1000);

        return () => clearInterval(timer);
    }, [isCoolingDown]);

    const inspectedEntry =
        logs.find((entry) => entry.id === selectedLogId) || logs[0] || null;

    const syncQuota = (rateLimit) => {
        if (!rateLimit || rateLimit.limit === null) return;
        setQuota({
            limit: rateLimit.limit,
            remaining: rateLimit.remaining ?? 0,
            resetAt: rateLimit.resetAt,
        });
    };

    const recordLog = (entryData) => {
        const entry = {
            id: crypto.randomUUID(),
            timestamp: new Date().toLocaleTimeString(),
            ...entryData,
        };
        setLogs((prev) => [entry, ...prev].slice(0, 50));
        setSelectedLogId(entry.id);
    };

    const handleSelectKey = (nextKey) => {
        setApiKey(nextKey);
        setQuota(null);
        setRetryAfter(0);
        setBurstSummary(null);
    };

    const executeSingleRequest = async (method, path, requestFn, formatSuccess) => {
        setLoading(true);
        try {
            const response = await requestFn();
            syncQuota(response.rateLimit);

            if (response.ok) {
                setRetryAfter(0);
                recordLog({
                    method,
                    path,
                    status: response.status,
                    durationMs: response.durationMs,
                    summary: formatSuccess(response.data),
                    rateLimit: response.rateLimit,
                    headers: response.headers,
                    body: response.data,
                });
                return;
            }

            if (response.networkError) {
                recordLog({
                    method,
                    path,
                    status: null,
                    durationMs: response.durationMs,
                    summary: response.networkError,
                    rateLimit: null,
                    headers: [],
                    body: { error: response.networkError },
                });
                return;
            }

            const detail = formatProblemDetail(
                response.data,
                `Request failed with status ${response.status}.`
            );

            if (response.status === 429) {
                const waitSeconds =
                    response.rateLimit?.retryAfter ?? response.data?.retryAfterSeconds ?? 0;
                if (waitSeconds > 0) {
                    setRetryAfter(waitSeconds);
                }
            }

            const suffix = response.status === 400 ? ' (0 tokens consumed)' : '';
            recordLog({
                method,
                path,
                status: response.status,
                durationMs: response.durationMs,
                summary: `${detail}${suffix}`,
                rateLimit: response.rateLimit,
                headers: response.headers,
                body: response.data,
            });
        } finally {
            setLoading(false);
        }
    };

    const handleBurstTest = async () => {
        setLoading(true);
        try {
            const summary = await runConcurrentBurst(apiKey, BURST_SIZE);
            setBurstSummary(summary);
            syncQuota(summary.latestQuota);

            if (summary.rateLimited > 0) {
                const waitSeconds =
                    summary.sampleResponse?.rateLimit?.retryAfter ??
                    summary.sampleResponse?.data?.retryAfterSeconds ??
                    0;
                if (waitSeconds > 0) {
                    setRetryAfter(waitSeconds);
                }
            } else {
                setRetryAfter(0);
            }

            const sample = summary.sampleResponse;
            recordLog({
                method: 'BURST',
                path: `${BURST_SIZE}x GET /api/limited`,
                status: summary.rateLimited > 0 ? 429 : sample?.status ?? null,
                durationMs: summary.totalDurationMs,
                summary: `${summary.allowed} allowed (200), ${summary.rateLimited} throttled (429), ${summary.unauthorized} unauthorized (401)`,
                rateLimit: summary.latestQuota,
                headers: sample?.headers || [],
                body: {
                    burstSize: summary.count,
                    totalDurationMs: summary.totalDurationMs,
                    counts: {
                        allowed200: summary.allowed,
                        throttled429: summary.rateLimited,
                        unauthorized401: summary.unauthorized,
                        otherErrors: summary.otherErrors,
                    },
                    remainingTokensReturned: summary.remainingSequence,
                    samplePayload: sample?.data ?? null,
                },
            });
        } finally {
            setLoading(false);
        }
    };

    const quotaPercentage =
        quota && quota.limit > 0
            ? Math.max(0, Math.min(100, Math.round((quota.remaining / quota.limit) * 100)))
            : 0;

    return (
        <main className="console-shell">
            <header className="page-header">
                <div>
                    <h1>Spring AOP Rate Limiter</h1>
                    <p>
                        API console driven by server-side Token Bucket headers, pessimistic row locking, and RFC 9457 ProblemDetail errors.
                    </p>
                </div>
            </header>

            <div className="console-grid">
                <section className="panel">
                    <div className="panel-header">
                        <h2>Request Controls</h2>
                        <span className="panel-subtitle">Target: /api</span>
                    </div>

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
                                    className={`btn-chip ${apiKey === preset.value ? 'btn-chip-active' : ''}`}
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

                    <div className="endpoint-list">
                        <button
                            type="button"
                            className="btn-endpoint"
                            disabled={loading}
                            onClick={() =>
                                executeSingleRequest(
                                    'GET',
                                    '/api/public',
                                    () => callPublicEndpoint(),
                                    (data) => data.message
                                )
                            }
                        >
                            <span className="method-badge method-get">GET</span>
                            <span className="endpoint-path">/api/public</span>
                            <span className="cost-pill">0 tokens</span>
                        </button>

                        <button
                            type="button"
                            className="btn-endpoint"
                            disabled={loading}
                            onClick={() =>
                                executeSingleRequest(
                                    'GET',
                                    '/api/limited',
                                    () => callLimitedEndpoint(apiKey),
                                    (data) => data.message
                                )
                            }
                        >
                            <span className="method-badge method-get">GET</span>
                            <span className="endpoint-path">/api/limited</span>
                            <span className="cost-pill">1 token</span>
                        </button>

                        <button
                            type="button"
                            className="btn-endpoint btn-endpoint-heavy"
                            disabled={loading}
                            onClick={() =>
                                executeSingleRequest(
                                    'POST',
                                    '/api/resources',
                                    () => createResource(apiKey, resourceName),
                                    (data) => `Created "${data.name}" (${data.id.slice(0, 8)})`
                                )
                            }
                        >
                            <span className="method-badge method-post">POST</span>
                            <span className="endpoint-path">/api/resources</span>
                            <span className="cost-pill cost-pill-heavy">5 tokens</span>
                        </button>
                    </div>

                    <div className="burst-box">
                        <div className="burst-header">
                            <div>
                                <h3>Concurrency Burst Test</h3>
                                <p>Fires {BURST_SIZE} parallel GET /api/limited requests via Promise.all to observe SELECT ... FOR UPDATE.</p>
                            </div>
                            <button
                                type="button"
                                className="btn-burst"
                                disabled={loading}
                                onClick={handleBurstTest}
                            >
                                Fire {BURST_SIZE}x Burst
                            </button>
                        </div>

                        {burstSummary && (
                            <div className="burst-metrics">
                                <div className="metric-card">
                                    <span className="metric-label">200 OK</span>
                                    <strong className="metric-value text-ok">{burstSummary.allowed}</strong>
                                </div>
                                <div className="metric-card">
                                    <span className="metric-label">429 Throttled</span>
                                    <strong className="metric-value text-throttled">{burstSummary.rateLimited}</strong>
                                </div>
                                <div className="metric-card">
                                    <span className="metric-label">401 Unauth</span>
                                    <strong className="metric-value text-unauth">{burstSummary.unauthorized}</strong>
                                </div>
                                <div className="metric-card">
                                    <span className="metric-label">Total Time</span>
                                    <strong className="metric-value">{burstSummary.totalDurationMs}ms</strong>
                                </div>
                            </div>
                        )}
                    </div>

                    <div className="quota-card">
                        <div className="quota-header">
                            <span>Server Quota State</span>
                            <span>Full reset: {formatResetTime(quota?.resetAt)}</span>
                        </div>

                        <div className="quota-numbers">
                            <strong>
                                {quota ? `${quota.remaining} / ${quota.limit} tokens` : 'No quota headers read yet'}
                            </strong>
                            {quota && <span>{quotaPercentage}%</span>}
                        </div>

                        <div className="quota-bar-track" role="progressbar" aria-valuenow={quotaPercentage} aria-valuemin={0} aria-valuemax={100}>
                            <div
                                className={`quota-bar-fill ${getQuotaTone(quota)}`}
                                style={{ width: `${quotaPercentage}%` }}
                            />
                        </div>

                        {retryAfter > 0 && (
                            <div className="retry-banner" role="status">
                                Throttled — Retry-After: <strong>{retryAfter}s</strong> (buttons stay enabled to test repeated 429s)
                            </div>
                        )}
                    </div>
                </section>

                <section className="panel inspector-panel">
                    <div className="panel-header">
                        <h2>Response Inspector</h2>
                        {inspectedEntry && (
                            <span className="panel-subtitle">{inspectedEntry.durationMs}ms</span>
                        )}
                    </div>

                    {!inspectedEntry ? (
                        <div className="inspector-empty">
                            Send a request or click any entry in the request log to inspect its HTTP status, rate-limit headers, and JSON body.
                        </div>
                    ) : (
                        <div className="inspector-body">
                            <div className="inspector-meta">
                                <span className={`status-badge ${getStatusTone(inspectedEntry.status)}`}>
                                    {inspectedEntry.status ?? 'NET'}
                                </span>
                                <span className="inspector-route">
                                    {inspectedEntry.method} {inspectedEntry.path}
                                </span>
                                <span className="inspector-time">{inspectedEntry.timestamp}</span>
                            </div>

                            <div className="inspector-section">
                                <h3>Exposed Response Headers</h3>
                                {inspectedEntry.headers.length === 0 ? (
                                    <p className="muted-note">No rate-limit or JSON headers exposed for this response.</p>
                                ) : (
                                    <table className="headers-table">
                                        <tbody>
                                            {inspectedEntry.headers.map((header) => (
                                                <tr key={header.name}>
                                                    <td className="header-key">{header.name}</td>
                                                    <td className="header-val">{header.value}</td>
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                )}
                            </div>

                            <div className="inspector-section inspector-json-section">
                                <h3>Response Body</h3>
                                <pre className="json-viewer">
                                    {JSON.stringify(inspectedEntry.body, null, 2)}
                                </pre>
                            </div>
                        </div>
                    )}
                </section>
            </div>

            <section className="panel logs-panel">
                <div className="panel-header">
                    <h2>Request Log ({logs.length})</h2>
                    <button
                        type="button"
                        className="btn-chip"
                        onClick={() => {
                            setLogs([]);
                            setSelectedLogId(null);
                        }}
                        disabled={logs.length === 0}
                    >
                        Clear
                    </button>
                </div>

                <div className="log-list">
                    {logs.length === 0 ? (
                        <div className="log-empty">No requests sent yet.</div>
                    ) : (
                        logs.map((entry) => (
                            <button
                                key={entry.id}
                                type="button"
                                className={`log-row ${inspectedEntry?.id === entry.id ? 'log-row-selected' : ''}`}
                                onClick={() => setSelectedLogId(entry.id)}
                            >
                                <span className="log-time">{entry.timestamp}</span>
                                <span className={`status-badge ${getStatusTone(entry.status)}`}>
                                    {entry.status ?? 'NET'}
                                </span>
                                <span className="log-route">
                                    {entry.method} {entry.path}
                                </span>
                                <span className="log-summary">{entry.summary}</span>
                                <span className="log-meta">
                                    {entry.rateLimit
                                        ? `${entry.rateLimit.remaining}/${entry.rateLimit.limit}t`
                                        : '—'}
                                </span>
                                <span className="log-latency">{entry.durationMs}ms</span>
                            </button>
                        ))
                    )}
                </div>
            </section>
        </main>
    );
}

export default App;