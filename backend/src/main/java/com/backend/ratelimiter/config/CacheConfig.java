package com.backend.ratelimiter.config;

import com.github.benmanes.caffeine.cache.Caffeine;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.cache.CacheManager;
import org.springframework.cache.annotation.EnableCaching;
import org.springframework.cache.caffeine.CaffeineCacheManager;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.Duration;

@Configuration
@EnableCaching
public class CacheConfig {

    public static final String ENDPOINT_COSTS_CACHE = "endpointCosts";

    @Bean
    public CacheManager cacheManager(
            @Value("${app.cache.endpoint-costs.max-size:500}") long maxSize,
            @Value("${app.cache.endpoint-costs.ttl-seconds:300}") long ttlSeconds
    ) {
        CaffeineCacheManager cacheManager = new CaffeineCacheManager(ENDPOINT_COSTS_CACHE);
        cacheManager.setCaffeine(Caffeine.newBuilder()
                .maximumSize(maxSize)
                .expireAfterWrite(Duration.ofSeconds(ttlSeconds))
                .recordStats());
        return cacheManager;
    }
}