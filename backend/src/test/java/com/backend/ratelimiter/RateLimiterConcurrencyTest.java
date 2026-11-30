package com.backend.ratelimiter;

import com.backend.ratelimiter.model.ApiKey;
import com.backend.ratelimiter.repository.ApiKeyRepository;
import com.backend.ratelimiter.service.RateLimitResult;
import com.backend.ratelimiter.service.RateLimitingService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.assertThat;

class RateLimiterConcurrencyTest extends AbstractIntegrationTest {

    private static final String FREE_API_KEY = "augusto-dev-key";

    @Autowired
    private RateLimitingService rateLimitingService;

    @Autowired
    private ApiKeyRepository apiKeyRepository;

    @BeforeEach
    void resetFreeApiKey() {
        ApiKey key = apiKeyRepository.findById(FREE_API_KEY).orElseThrow();
        key.setTokens(10);
        key.setLastRefillTimestamp(System.currentTimeMillis());
        apiKeyRepository.saveAndFlush(key);
    }

    @Test
    void shouldAllowExactlyBucketCapacityUnderConcurrentBurstWithoutLostUpdates() throws Exception {
        int totalRequests = 25;
        List<RateLimitResult> results = runConcurrently(totalRequests, "get_limited_data");

        List<RateLimitResult> allowed = results.stream().filter(RateLimitResult::allowed).toList();
        List<RateLimitResult> rejected = results.stream().filter(r -> !r.allowed()).toList();

        assertThat(allowed).hasSize(10);
        assertThat(rejected).hasSize(15);
        assertThat(allowed)
                .extracting(RateLimitResult::remaining)
                .containsExactlyInAnyOrder(9, 8, 7, 6, 5, 4, 3, 2, 1, 0);

        ApiKey persisted = apiKeyRepository.findById(FREE_API_KEY).orElseThrow();
        assertThat(persisted.getTokens()).isZero();
    }

    @Test
    void shouldEnforceWeightedEndpointCostAtomicallyUnderConcurrentBurst() throws Exception {
        int totalRequests = 10;
        List<RateLimitResult> results = runConcurrently(totalRequests, "create_resource");

        List<RateLimitResult> allowed = results.stream().filter(RateLimitResult::allowed).toList();
        List<RateLimitResult> rejected = results.stream().filter(r -> !r.allowed()).toList();

        assertThat(allowed).hasSize(2);
        assertThat(rejected).hasSize(8);
        assertThat(allowed)
                .extracting(RateLimitResult::remaining)
                .containsExactlyInAnyOrder(5, 0);

        ApiKey persisted = apiKeyRepository.findById(FREE_API_KEY).orElseThrow();
        assertThat(persisted.getTokens()).isZero();
    }

    private List<RateLimitResult> runConcurrently(int threadCount, String endpointName) throws Exception {
        CountDownLatch readyLatch = new CountDownLatch(threadCount);
        CountDownLatch startLatch = new CountDownLatch(1);
        List<Future<RateLimitResult>> futures = new ArrayList<>(threadCount);

        try (ExecutorService executor = Executors.newFixedThreadPool(threadCount)) {
            for (int i = 0; i < threadCount; i++) {
                futures.add(executor.submit(() -> {
                    readyLatch.countDown();
                    if (!startLatch.await(10, TimeUnit.SECONDS)) {
                        throw new IllegalStateException("Timed out waiting for concurrent start gate.");
                    }
                    return rateLimitingService.tryConsume(FREE_API_KEY, endpointName);
                }));
            }

            assertThat(readyLatch.await(10, TimeUnit.SECONDS)).isTrue();
            startLatch.countDown();

            List<RateLimitResult> results = new ArrayList<>(threadCount);
            for (Future<RateLimitResult> future : futures) {
                results.add(future.get(15, TimeUnit.SECONDS));
            }
            return results;
        }
    }
}