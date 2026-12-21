/*
 * Copyright 2025 Commonwealth Scientific and Industrial Research
 * Organisation (CSIRO) ABN 41 687 119 230.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import type { FetchResourceCallback } from '@aehrc/sdc-populate';

/** One request received by a strict request callback, in the order it was received. */
export interface RecordedRequest {
  query: string;
  sourceServerUrl: string;
  matched: boolean;
}

/**
 * Normalises a query so that parameter order does not matter: `Observation?b=2&a=1` and
 * `Observation?a=1&b=2` give the same key. Repeated parameters keep all their values.
 */
export function requestKey(query: string): string {
  const separator = query.indexOf('?');
  if (separator < 0) {
    return query;
  }
  const entries = [...new URLSearchParams(query.slice(separator + 1))].sort(([ak, av], [bk, bv]) =>
    ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0
  );
  return `${query.slice(0, separator)}?${new URLSearchParams(entries)}`;
}

/**
 * Builds a `fetchResourceCallback` that answers only the listed queries and records every request.
 *
 * A request must match a listed query exactly, apart from parameter order. Any other request is
 * recorded as unmatched and rejected, which `BehavioralTestWrapper` turns into a visible
 * initialisation failure. Listing the same query twice throws. Responses are cloned on the way in
 * and out, so neither the caller's fixtures nor earlier responses can be changed by population.
 *
 * List an expected empty search with an explicit empty searchset Bundle.
 */
export function createStrictRequests(
  responses: Iterable<readonly [query: string, response: unknown]>
): { fetchResourceCallback: FetchResourceCallback; requests: RecordedRequest[] } {
  const byKey = new Map<string, unknown>();
  for (const [query, response] of responses) {
    const key = requestKey(query);
    if (byKey.has(key)) {
      throw new Error(`Duplicate request fixture: ${query}`);
    }
    byKey.set(key, structuredClone(response));
  }

  const requests: RecordedRequest[] = [];
  const fetchResourceCallback: FetchResourceCallback = async (query, requestConfig) => {
    const key = requestKey(query);
    const matched = byKey.has(key);
    requests.push({ query, sourceServerUrl: requestConfig.sourceServerUrl, matched });
    if (!matched) {
      throw new Error(`Unexpected request (${requestConfig.sourceServerUrl}): ${query}`);
    }
    return structuredClone(byKey.get(key));
  };

  return { fetchResourceCallback, requests };
}
