-- Schema only. Run backfill-event separately (pre-backfill closed historical months online with
-- --before-current-month, then run the final pass with all ClickHouse writers stopped).
--
-- createdAt and id are immutable for an event, even when a user merge reassigns userId,
-- sessionId, deviceId, userIdentifier and userDisplayName. All revisions of an event therefore
-- share one monthly partition and one sorting key. Sorting by (projectId, createdAt, id) gives
-- exact date-range pruning and automatic per-partition FINAL; per-user lookups use user_id_idx
-- to find candidate (createdAt, id) keys and resolve their latest revision through the primary key.
CREATE TABLE IF NOT EXISTS event_v2 (
    projectId UInt64,
    userId UInt64,
    sessionId String,
    contextId String DEFAULT '',
    deviceId UInt64 DEFAULT 0,
    id String,
    name String,
    createdAt DateTime64(3, 'UTC'),
    isPageView UInt8 DEFAULT 0,
    countryCode LowCardinality(FixedString(2)),
    city String,
    latitude Nullable(Float32) DEFAULT NULL,
    longitude Nullable(Float32) DEFAULT NULL,
    osName LowCardinality(String),
    osVersion LowCardinality(String),
    clientName LowCardinality(String),
    clientVersion LowCardinality(String),
    clientType LowCardinality(String),
    deviceType LowCardinality(String),
    userIdentifier String DEFAULT '',
    userDisplayName String DEFAULT '',
    userAgent String DEFAULT '',
    referrer String DEFAULT '',
    referrerUrl String DEFAULT referrer,
    referrerType String DEFAULT 'unknown',
    origin String DEFAULT '',
    pathname String DEFAULT '',
    queryParams String DEFAULT '',
    urlHash String DEFAULT '',
    utmSource String DEFAULT '',
    utmMedium String DEFAULT '',
    utmCampaign String DEFAULT '',
    utmContent String DEFAULT '',
    utmTerm String DEFAULT '',
    requestHeaders String DEFAULT '{}',
    customData String DEFAULT '{}',
    importSource String DEFAULT '',
    revision UInt64 DEFAULT 1,
    -- Let per-user lookups skip granules instead of scanning the whole project.
    INDEX user_id_idx userId TYPE bloom_filter(0.01) GRANULARITY 1
) ENGINE = ReplacingMergeTree(revision)
PARTITION BY toYYYYMM(createdAt)
ORDER BY (projectId, createdAt, id)
SETTINGS index_granularity = 8192;
