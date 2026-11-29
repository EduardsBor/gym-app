'use strict';

// Independent release expectation; do not read the production value here.
// Update these expectations together when the service-worker cache is bumped.
const previousCacheName = 'moyzal-v173-shelf';
const expectedCacheName = 'moyzal-v174-idle';
const expectedVersionLabel = '1.0 (v174-idle)';
const expectedCacheDeclaration = new RegExp(`^var SW_CACHE='${expectedCacheName}';\\s*$`);

module.exports = { previousCacheName, expectedCacheDeclaration, expectedCacheName, expectedVersionLabel };
