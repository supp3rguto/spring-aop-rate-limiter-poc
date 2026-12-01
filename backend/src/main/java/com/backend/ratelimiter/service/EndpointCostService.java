package com.backend.ratelimiter.service;

import com.backend.ratelimiter.config.CacheConfig;
import com.backend.ratelimiter.model.EndpointCost;
import com.backend.ratelimiter.repository.EndpointCostRepository;
import org.springframework.cache.annotation.Cacheable;
import org.springframework.stereotype.Service;

@Service
public class EndpointCostService {

    public static final int DEFAULT_ENDPOINT_COST = 1;

    private final EndpointCostRepository endpointCostRepository;

    public EndpointCostService(EndpointCostRepository endpointCostRepository) {
        this.endpointCostRepository = endpointCostRepository;
    }

    @Cacheable(cacheNames = CacheConfig.ENDPOINT_COSTS_CACHE, key = "#endpointName")
    public int getTokenCost(String endpointName) {
        return endpointCostRepository.findByEndpointName(endpointName)
                .map(EndpointCost::getTokenCost)
                .orElse(DEFAULT_ENDPOINT_COST);
    }
}