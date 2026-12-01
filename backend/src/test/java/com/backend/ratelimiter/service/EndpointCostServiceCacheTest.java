package com.backend.ratelimiter.service;

import com.backend.ratelimiter.config.CacheConfig;
import com.backend.ratelimiter.model.EndpointCost;
import com.backend.ratelimiter.repository.EndpointCostRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.cache.Cache;
import org.springframework.cache.CacheManager;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.test.context.junit.jupiter.SpringJUnitConfig;

import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@SpringJUnitConfig(classes = {
        CacheConfig.class,
        EndpointCostService.class,
        EndpointCostServiceCacheTest.MockRepositoryConfig.class
})
class EndpointCostServiceCacheTest {

    @Configuration
    static class MockRepositoryConfig {
        @Bean
        EndpointCostRepository endpointCostRepository() {
            return Mockito.mock(EndpointCostRepository.class);
        }
    }

    @Autowired
    private EndpointCostService endpointCostService;

    @Autowired
    private EndpointCostRepository endpointCostRepository;

    @Autowired
    private CacheManager cacheManager;

    @BeforeEach
    void setUp() {
        Mockito.reset(endpointCostRepository);
        Cache cache = cacheManager.getCache(CacheConfig.ENDPOINT_COSTS_CACHE);
        if (cache != null) {
            cache.clear();
        }
    }

    @Test
    void shouldCacheConfiguredEndpointCostAcrossRepeatedLookups() {
        EndpointCost cost = new EndpointCost();
        cost.setId(1L);
        cost.setEndpointName("create_resource");
        cost.setTokenCost(5);
        when(endpointCostRepository.findByEndpointName("create_resource")).thenReturn(Optional.of(cost));

        int first = endpointCostService.getTokenCost("create_resource");
        int second = endpointCostService.getTokenCost("create_resource");

        assertThat(first).isEqualTo(5);
        assertThat(second).isEqualTo(5);
        verify(endpointCostRepository, times(1)).findByEndpointName("create_resource");
    }

    @Test
    void shouldCacheDefaultCostWhenEndpointIsUnmapped() {
        when(endpointCostRepository.findByEndpointName("unmapped_endpoint")).thenReturn(Optional.empty());

        int first = endpointCostService.getTokenCost("unmapped_endpoint");
        int second = endpointCostService.getTokenCost("unmapped_endpoint");

        assertThat(first).isEqualTo(EndpointCostService.DEFAULT_ENDPOINT_COST);
        assertThat(second).isEqualTo(EndpointCostService.DEFAULT_ENDPOINT_COST);
        verify(endpointCostRepository, times(1)).findByEndpointName("unmapped_endpoint");
    }

    @Test
    void shouldQueryRepositoryAgainAfterCacheEviction() {
        EndpointCost initial = new EndpointCost();
        initial.setId(1L);
        initial.setEndpointName("get_limited_data");
        initial.setTokenCost(1);

        EndpointCost updated = new EndpointCost();
        updated.setId(1L);
        updated.setEndpointName("get_limited_data");
        updated.setTokenCost(3);

        when(endpointCostRepository.findByEndpointName("get_limited_data"))
                .thenReturn(Optional.of(initial))
                .thenReturn(Optional.of(updated));

        assertThat(endpointCostService.getTokenCost("get_limited_data")).isEqualTo(1);
        cacheManager.getCache(CacheConfig.ENDPOINT_COSTS_CACHE).evict("get_limited_data");
        assertThat(endpointCostService.getTokenCost("get_limited_data")).isEqualTo(3);

        verify(endpointCostRepository, times(2)).findByEndpointName("get_limited_data");
    }
}