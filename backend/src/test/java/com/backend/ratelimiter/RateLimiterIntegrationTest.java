package com.backend.ratelimiter;

import com.backend.ratelimiter.aop.RateLimitHeaders;
import com.backend.ratelimiter.model.ApiKey;
import com.backend.ratelimiter.repository.ApiKeyRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.greaterThan;
import static org.hamcrest.Matchers.notNullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class RateLimiterIntegrationTest extends AbstractIntegrationTest {

    private static final String FREE_API_KEY = "augusto-dev-key";

    @Autowired
    private MockMvc mockMvc;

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
    void shouldAllowPublicEndpointWithoutRateLimitHeaders() throws Exception {
        mockMvc.perform(get("/api/public"))
                .andExpect(status().isOk())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.message").value("Public endpoint accessed."))
                .andExpect(jsonPath("$.timestamp").exists())
                .andExpect(header().doesNotExist(RateLimitHeaders.LIMIT))
                .andExpect(header().doesNotExist(RateLimitHeaders.REMAINING));
    }

    @Test
    void shouldReturn401ProblemDetailWhenApiKeyHeaderIsMissing() throws Exception {
        mockMvc.perform(get("/api/limited"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.title").value("Unauthorized API Key"))
                .andExpect(jsonPath("$.detail").value("Missing X-API-KEY header."));
    }

    @Test
    void shouldReturn401ProblemDetailWhenApiKeyIsUnknown() throws Exception {
        mockMvc.perform(get("/api/limited")
                        .header(RateLimitHeaders.API_KEY, "non-existent-key"))
                .andExpect(status().isUnauthorized())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.title").value("Unauthorized API Key"))
                .andExpect(jsonPath("$.detail").value("Invalid API key."));
    }

    @Test
    void shouldReturn400WithoutConsumingTokensWhenPayloadIsInvalid() throws Exception {
        mockMvc.perform(post("/api/resources")
                        .header(RateLimitHeaders.API_KEY, FREE_API_KEY)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\": \"   \"}"))
                .andExpect(status().isBadRequest())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(jsonPath("$.title").value("Invalid Request"))
                .andExpect(jsonPath("$.errors.name").value("Resource name must not be blank."));

        ApiKey unchanged = apiKeyRepository.findById(FREE_API_KEY).orElseThrow();
        assertThat(unchanged.getTokens()).isEqualTo(10);
    }

    @Test
    void shouldConsumeWeightedTokensAndExposeRateLimitHeadersOnResourceCreation() throws Exception {
        mockMvc.perform(post("/api/resources")
                        .header(HttpHeaders.ORIGIN, "http://localhost:5173")
                        .header(RateLimitHeaders.API_KEY, FREE_API_KEY)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\": \"  report-q4  \"}"))
                .andExpect(status().isCreated())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_JSON))
                .andExpect(jsonPath("$.id", notNullValue()))
                .andExpect(jsonPath("$.name").value("report-q4"))
                .andExpect(jsonPath("$.createdAt", notNullValue()))
                .andExpect(header().string(RateLimitHeaders.LIMIT, "10"))
                .andExpect(header().string(RateLimitHeaders.REMAINING, "5"))
                .andExpect(header().exists(RateLimitHeaders.RESET))
                .andExpect(header().string(
                        HttpHeaders.ACCESS_CONTROL_EXPOSE_HEADERS,
                        containsString(RateLimitHeaders.REMAINING)
                ));
    }

    @Test
    void shouldReturn429WithRetryAfterAndProblemDetailWhenQuotaIsExhausted() throws Exception {
        // lembrete: consumo de 10 tokens (2 calls x 5 tokens cada um)
        for (int i = 0; i < 2; i++) {
            mockMvc.perform(post("/api/resources")
                            .header(RateLimitHeaders.API_KEY, FREE_API_KEY)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"name\": \"item-" + i + "\"}"))
                    .andExpect(status().isCreated());
        }

        mockMvc.perform(get("/api/limited")
                        .header(RateLimitHeaders.API_KEY, FREE_API_KEY))
                .andExpect(status().isTooManyRequests())
                .andExpect(content().contentTypeCompatibleWith(MediaType.APPLICATION_PROBLEM_JSON))
                .andExpect(header().string(RateLimitHeaders.LIMIT, "10"))
                .andExpect(header().string(RateLimitHeaders.REMAINING, "0"))
                .andExpect(header().exists(RateLimitHeaders.RESET))
                .andExpect(header().exists(RateLimitHeaders.RETRY_AFTER))
                .andExpect(jsonPath("$.title").value("Rate Limit Exceeded"))
                .andExpect(jsonPath("$.limit").value(10))
                .andExpect(jsonPath("$.remaining").value(0))
                .andExpect(jsonPath("$.retryAfterSeconds", greaterThan(0)));
    }
}