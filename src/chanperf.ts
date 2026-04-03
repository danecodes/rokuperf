// chanperf.ts — Parser for Roku ECP /chanperf response
//
// The actual XML parsing is in ecp.ts (parseChanperf). This module
// re-exports it and provides the standalone parseChanperfXml helper
// for use when you have raw XML text instead of pre-parsed data.

import { XMLParser } from 'fast-xml-parser';
import type { ChanperfResult } from './types.js';
import { parseChanperf } from './ecp.js';

export { parseChanperf };

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseAttributeValue: false,
  parseTagValue: false,
  processEntities: false,
  ignoreDeclaration: true,
});

/**
 * Parse raw chanperf XML text into a ChanperfResult.
 * Used in unit tests and anywhere raw XML is available.
 */
export function parseChanperfXml(xml: string): ChanperfResult {
  const data = xmlParser.parse(xml) as Record<string, unknown>;
  return parseChanperf(data);
}
