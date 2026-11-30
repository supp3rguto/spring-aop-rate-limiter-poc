package com.backend.ratelimiter.service;

import com.backend.ratelimiter.exception.ApiKeyInvalidException;
import com.backend.ratelimiter.model.ApiKey;
import com.backend.ratelimiter.model.EndpointCost;
import com.backend.ratelimiter.model.Plan;
import com.backend.ratelimiter.repository.ApiKeyRepository;
import com.backend.ratelimiter.repository.EndpointCostRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class RateLimitingServiceTest {

    private static final long BASE_EPOCH_SECONDS = 1_700_000_000L;
    private static final String API_KEY_ID = "augusto-dev-key";

    @Mock
    private ApiKeyRepository apiKeyRepository;

    @Mock
    private EndpointCostRepository endpointCostRepository;

    private MutableClock clock;
    private RateLimitingService rateLimitingService;
    private Plan freePlan;

    @BeforeEach
    void setUp() {
        clock = new MutableClock(Instant.ofEpochSecond(BASE_EPOCH_SECONDS), ZoneOffset.UTC);
        rateLimitingService = new RateLimitingService(apiKeyRepository, endpointCostRepository, clock);

        freePlan = new Plan();
        freePlan.setId(1L);
        freePlan.setName("Free");
        freePlan.setBucketCapacity(10);
        freePlan.setRefillRateSeconds(60); // 1 token every 6 seconds
    }

    @Test
    void shouldInitializeBucketAndConsumeWhenLastRefillIsZero() {
        ApiKey key = createApiKey(10, 0L);
        when(endpointCostRepository.findByEndpointName("get_limited_data"))
                .thenReturn(Optional.of(createEndpointCost("get_limited_data", 1)));
        when(apiKeyRepository.findByIdForUpdate(API_KEY_ID)).thenReturn(Optional.of(key));

        RateLimitResult result = rateLimitingService.tryConsume(API_KEY_ID, "get_limited_data");

        assertThat(result.allowed()).isTrue();
        assertThat(result.limit()).isEqualTo(10);
        assertThat(result.remaining()).isEqualTo(9);
        assertThat(result.resetAtEpochSeconds()).isEqualTo(BASE_EPOCH_SECONDS + 6);
        assertThat(result.retryAfterSeconds()).isZero();
        assertThat(key.getTokens()).isEqualTo(9);
        assertThat(key.getLastRefillTimestamp()).isEqualTo(clock.millis());
    }

    @Test
    void shouldFallbackToDefaultCostWhenEndpointIsNotConfigured() {
        ApiKey key = createApiKey(10, clock.millis());
        when(endpointCostRepository.findByEndpointName("unmapped_endpoint")).thenReturn(Optional.empty());
        when(apiKeyRepository.findByIdForUpdate(API_KEY_ID)).thenReturn(Optional.of(key));

        RateLimitResult result = rateLimitingService.tryConsume(API_KEY_ID, "unmapped_endpoint");

        assertThat(result.allowed()).isTrue();
        assertThat(result.remaining()).isEqualTo(9);
        assertThat(key.getTokens()).isEqualTo(9);
    }

    @Test
    void shouldPreserveFractionalElapsedTimeAcrossContinuousRefills() {
        long startMs = clock.millis();
        ApiKey key = createApiKey(0, startMs);
        when(endpointCostRepository.findByEndpointName("get_limited_data"))
                .thenReturn(Optional.of(createEndpointCost("get_limited_data", 1)));
        when(apiKeyRepository.findByIdForUpdate(API_KEY_ID)).thenReturn(Optional.of(key));

        clock.advance(Duration.ofSeconds(9));
        RateLimitResult first = rateLimitingService.tryConsume(API_KEY_ID, "get_limited_data");

        assertThat(first.allowed()).isTrue();
        assertThat(first.remaining()).isZero();
        assertThat(key.getLastRefillTimestamp()).isEqualTo(startMs + 6_000L);

        clock.advance(Duration.ofSeconds(3));
        RateLimitResult second = rateLimitingService.tryConsume(API_KEY_ID, "get_limited_data");

        assertThat(second.allowed()).isTrue();
        assertThat(second.remaining()).isZero();
        assertThat(key.getLastRefillTimestamp()).isEqualTo(startMs + 12_000L);
    }

    @Test
    void shouldRefillToFullCapacityWhenFullWindowElapses() {
        ApiKey key = createApiKey(2, clock.millis());
        when(endpointCostRepository.findByEndpointName("create_resource"))
                .thenReturn(Optional.of(createEndpointCost("create_resource", 5)));
        when(apiKeyRepository.findByIdForUpdate(API_KEY_ID)).thenReturn(Optional.of(key));

        clock.advance(Duration.ofSeconds(120));
        RateLimitResult result = rateLimitingService.tryConsume(API_KEY_ID, "create_resource");

        assertThat(result.allowed()).isTrue();
        assertThat(result.remaining()).isEqualTo(5);
        assertThat(key.getTokens()).isEqualTo(5);
        assertThat(key.getLastRefillTimestamp()).isEqualTo(clock.millis());
    }

    @Test
    void shouldRejectWithoutMutatingEntityAndComputeExactRetryAfter() {
        long startMs = clock.millis();
        ApiKey key = createApiKey(1, startMs);
        when(endpointCostRepository.findByEndpointName("create_resource"))
                .thenReturn(Optional.of(createEndpointCost("create_resource", 5)));
        when(apiKeyRepository.findByIdForUpdate(API_KEY_ID)).thenReturn(Optional.of(key));

        clock.advance(Duration.ofSeconds(2));
        RateLimitResult result = rateLimitingService.tryConsume(API_KEY_ID, "create_resource");

        assertThat(result.allowed()).isFalse();
        assertThat(result.limit()).isEqualTo(10);
        assertThat(result.remaining()).isEqualTo(1);
        assertThat(result.retryAfterSeconds()).isEqualTo(22L);
        assertThat(result.resetAtEpochSeconds()).isEqualTo(BASE_EPOCH_SECONDS + 54);

        assertThat(key.getTokens()).isEqualTo(1);
        assertThat(key.getLastRefillTimestamp()).isEqualTo(startMs);
        verify(apiKeyRepository, never()).save(any());
    }

    @Test
    void shouldCapRetryAfterToRefillPeriodWhenCostExceedsBucketCapacity() {
        ApiKey key = createApiKey(10, clock.millis());
        when(endpointCostRepository.findByEndpointName("heavy_export"))
                .thenReturn(Optional.of(createEndpointCost("heavy_export", 15)));
        when(apiKeyRepository.findByIdForUpdate(API_KEY_ID)).thenReturn(Optional.of(key));

        RateLimitResult result = rateLimitingService.tryConsume(API_KEY_ID, "heavy_export");

        assertThat(result.allowed()).isFalse();
        assertThat(result.remaining()).isEqualTo(10);
        assertThat(result.retryAfterSeconds()).isEqualTo(60L);
    }

    @Test
    void shouldThrowApiKeyInvalidExceptionWhenKeyDoesNotExist() {
        when(endpointCostRepository.findByEndpointName("get_limited_data")).thenReturn(Optional.empty());
        when(apiKeyRepository.findByIdForUpdate("unknown-key")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> rateLimitingService.tryConsume("unknown-key", "get_limited_data"))
                .isInstanceOf(ApiKeyInvalidException.class)
                .hasMessage("Invalid API key.");
    }

    private ApiKey createApiKey(int tokens, long lastRefillTimestamp) {
        ApiKey key = new ApiKey();
        key.setApiKey(API_KEY_ID);
        key.setUserId("augusto_user");
        key.setPlan(freePlan);
        key.setTokens(tokens);
        key.setLastRefillTimestamp(lastRefillTimestamp);
        return key;
    }

    private EndpointCost createEndpointCost(String name, int cost) {
        EndpointCost endpointCost = new EndpointCost();
        endpointCost.setId(1L);
        endpointCost.setEndpointName(name);
        endpointCost.setTokenCost(cost);
        return endpointCost;
    }

    private static final class MutableClock extends Clock {
        private Instant instant;
        private final ZoneId zone;

        private MutableClock(Instant initialInstant, ZoneId zone) {
            this.instant = initialInstant;
            this.zone = zone;
        }

        void advance(Duration duration) {
            this.instant = this.instant.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return zone;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return new MutableClock(instant, zone);
        }

        @Override
        public Instant instant() {
            return instant;
        }
    }
}