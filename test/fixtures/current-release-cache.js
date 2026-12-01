'use strict';

// Independent release expectation; do not read the production value here.
// Update this one fixture with the next service-worker cache bump.
const expectedCacheName = 'moyzal-v181-coachloss-complete';
const expectedCacheDeclaration = new RegExp(`^var SW_CACHE='${expectedCacheName}';\\s*$`);

module.exports = { expectedCacheDeclaration, expectedCacheName };
