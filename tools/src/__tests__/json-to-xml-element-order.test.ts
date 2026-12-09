/**
 * Tests for child element order in JSON to XML conversion
 *
 * JSON object property order is not significant, but the MPD XSD defines the
 * order of child elements (xs:sequence). The converter has to emit child
 * elements in XSD sequence order regardless of the JSON property order.
 */

import { describe, it, expect } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { JsonToXmlConverter } from '../json-to-xml-converter'
import { RoundTripValidator } from '../round-trip-validator'

const EXAMPLES_DIR = path.join(__dirname, '..', '..', '..', 'test-vectors', 'iso-23009-1')

type Json = Record<string, unknown>

/** True if the property value becomes one or more child elements (object or array of objects) */
function isElementValue(value: unknown): boolean {
    if (Array.isArray(value)) {
        return value.length > 0 && value.every(item => item !== null && typeof item === 'object')
    }
    return value !== null && typeof value === 'object'
}

/**
 * Return a deep copy in which the element properties of every object are
 * rearranged by `permute`. Attribute properties keep their position and array
 * item order is not touched. `$ns` and extension content are copied as-is.
 */
function permuteElementProperties(value: unknown, permute: (keys: string[]) => string[], prefixes: string[]): unknown {
    if (Array.isArray(value)) {
        return value.map(item => permuteElementProperties(item, permute, prefixes))
    }
    if (value === null || typeof value !== 'object') {
        return value
    }
    const obj = value as Json
    const keys = Object.keys(obj)
    const elementKeys = keys.filter(key => key !== '$ns' && isElementValue(obj[key]))
    const permuted = permute(elementKeys)
    let next = 0
    const result: Json = {}
    for (const key of keys) {
        const target = elementKeys.includes(key) ? permuted[next++] : key
        const isOpaque = target === '$ns' || prefixes.includes(target)
        result[target] = isOpaque ? obj[target] : permuteElementProperties(obj[target], permute, prefixes)
    }
    return result
}

const reverse = (keys: string[]): string[] => [...keys].reverse()
/** Deterministic shuffle: odd positions first, then even positions in reverse */
const shuffle = (keys: string[]): string[] => [
    ...keys.filter((_, index) => index % 2 === 1),
    ...keys.filter((_, index) => index % 2 === 0).reverse(),
]

/** Names of all elements in document order */
function elementNames(xml: string): string[] {
    const withoutComments = xml.replace(/<!--[\s\S]*?-->/g, '')
    return Array.from(withoutComments.matchAll(/<([A-Za-z_][\w.:-]*)/g), match => match[1])
}

/** Assert that the given markers appear in the XML string in the given order */
function expectInOrder(xml: string, markers: string[]): void {
    const positions = markers.map(marker => xml.indexOf(marker))
    for (let i = 0; i < markers.length; i++) {
        expect(positions[i], `"${markers[i]}" not found`).toBeGreaterThanOrEqual(0)
        if (i > 0) {
            expect(positions[i], `"${markers[i]}" should follow "${markers[i - 1]}"`).toBeGreaterThan(positions[i - 1])
        }
    }
}

/** A document with all properties in schema order (attributes first, then elements in XSD sequence order) */
function schemaOrderedDocument(): Json {
    return {
        'profiles': 'urn:mpeg:dash:profile:isoff-live:2011',
        'type': 'static',
        'mediaPresentationDuration': 'PT30S',
        'minBufferTime': 'PT2S',
        'ProgramInformation': [{ 'Title': 'Element order' }],
        'BaseURL': [{ '$value': 'https://a.example.com/' }, { '$value': 'https://b.example.com/' }],
        'Period': [
            {
                'id': 'p0',
                'duration': 'PT10S',
                'BaseURL': [{ '$value': 'p0/' }],
                'AssetIdentifier': { 'schemeIdUri': 'urn:example:asset', 'value': 'a1' },
                'EventStream': [{
                    'schemeIdUri': 'urn:example:events',
                    'timescale': 1000,
                    'Event': [
                        { 'presentationTime': 0, 'id': 2 },
                        { 'presentationTime': 1000, 'id': 0 },
                        { 'presentationTime': 2000, 'id': 1 },
                    ],
                }],
                'AdaptationSet': [{
                    'id': 1,
                    'mimeType': 'video/mp4',
                    'codecs': 'avc1.64001f',
                    'ContentProtection': [{ 'schemeIdUri': 'urn:mpeg:dash:mp4protection:2011', 'value': 'cenc' }],
                    'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:p' }],
                    'Label': [{ '$value': 'Video' }],
                    'Role': [{ 'schemeIdUri': 'urn:mpeg:dash:role:2011', 'value': 'main' }],
                    'BaseURL': [{ '$value': 'video/' }],
                    'SegmentTemplate': {
                        'timescale': 1000,
                        'media': 'v-$Time$.m4s',
                        'Initialization': { 'sourceURL': 'v-init.mp4' },
                        'SegmentTimeline': {
                            'S': [{ 't': 0, 'd': 3000 }, { 'd': 1000, 'r': 2 }, { 'd': 2000 }, { 'd': 2000 }],
                        },
                        'BitstreamSwitching': { 'sourceURL': 'v-bs.mp4' },
                    },
                    'Representation': [
                        {
                            'id': 'v1',
                            'bandwidth': 1000000,
                            'width': 1280,
                            'height': 720,
                            'EssentialProperty': [{ 'schemeIdUri': 'urn:example:e' }],
                            'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:s' }],
                            'BaseURL': [{ '$value': 'v1/' }],
                            'SubRepresentation': [{ 'level': 0, 'bandwidth': 500000 }],
                            'SegmentTemplate': {
                                'timescale': 1000,
                                'duration': 2000,
                                'media': 'v1-$Number$.m4s',
                                'initialization': 'v1-init.mp4',
                            },
                        },
                        { 'id': 'v0', 'bandwidth': 500000, 'width': 640, 'height': 360 },
                    ],
                }],
                'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:period' }],
            },
            { 'id': 'p2', 'duration': 'PT10S' },
            { 'id': 'p1', 'duration': 'PT10S' },
        ],
        'UTCTiming': [
            { 'schemeIdUri': 'urn:mpeg:dash:utc:http-iso:2014', 'value': 'https://time.example.com/b' },
            { 'schemeIdUri': 'urn:mpeg:dash:utc:http-iso:2014', 'value': 'https://time.example.com/a' },
        ],
    }
}

describe('JsonToXmlConverter element order', () => {
    const converter = new JsonToXmlConverter()

    describe('Issue #31 reproduction', () => {
        const repro: Json = {
            'profiles': 'urn:mpeg:dash:profile:isoff-live:2011',
            'type': 'static',
            'mediaPresentationDuration': 'PT10S',
            'minBufferTime': 'PT2S',
            'Period': [{
                'id': 'p0',
                'AdaptationSet': [{
                    'Representation': [{ 'id': 'v1', 'bandwidth': 1000000 }],
                    'SegmentTemplate': { 'timescale': 1000, 'duration': 2000, 'media': 'v-$Number$.m4s', 'initialization': 'v-init.mp4' },
                    'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:p' }],
                    'id': 1,
                    'mimeType': 'video/mp4',
                    'codecs': 'avc1.64001f',
                }],
            }],
        }

        it('should produce XSD-valid XML when properties are not in schema order', () => {
            const result = converter.convertWithValidation(repro)

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)
        })

        it('should emit child elements in XSD sequence order', () => {
            const xml = converter.convert(repro)

            expectInOrder(xml, ['<AdaptationSet', '<SupplementalProperty', '<SegmentTemplate', '<Representation'])
        })

        it('should produce the same output as for schema-ordered properties', () => {
            const ordered: Json = {
                'profiles': 'urn:mpeg:dash:profile:isoff-live:2011',
                'type': 'static',
                'mediaPresentationDuration': 'PT10S',
                'minBufferTime': 'PT2S',
                'Period': [{
                    'id': 'p0',
                    'AdaptationSet': [{
                        'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:p' }],
                        'SegmentTemplate': { 'timescale': 1000, 'duration': 2000, 'media': 'v-$Number$.m4s', 'initialization': 'v-init.mp4' },
                        'Representation': [{ 'id': 'v1', 'bandwidth': 1000000 }],
                        'id': 1,
                        'mimeType': 'video/mp4',
                        'codecs': 'avc1.64001f',
                    }],
                }],
            }

            expect(converter.convert(repro)).toBe(converter.convert(ordered))
        })
    })

    describe('Property order independence', () => {
        const ordered = schemaOrderedDocument()
        const orderedXml = converter.convert(ordered)

        it('should emit a schema-ordered document in XSD sequence order', () => {
            const result = converter.convertWithValidation(ordered)

            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)
            expect(elementNames(orderedXml)).toEqual([
                'MPD',
                'ProgramInformation', 'Title',
                'BaseURL', 'BaseURL',
                'Period',
                'BaseURL', 'AssetIdentifier',
                'EventStream', 'Event', 'Event', 'Event',
                'AdaptationSet',
                'ContentProtection', 'SupplementalProperty', 'Label', 'Role', 'BaseURL',
                'SegmentTemplate', 'Initialization', 'SegmentTimeline', 'S', 'S', 'S', 'S', 'BitstreamSwitching',
                'Representation',
                'EssentialProperty', 'SupplementalProperty', 'BaseURL', 'SubRepresentation', 'SegmentTemplate',
                'Representation',
                'SupplementalProperty',
                'Period', 'Period',
                'UTCTiming', 'UTCTiming',
            ])
        })

        for (const [name, permute] of [['reversed', reverse], ['shuffled', shuffle]] as const) {
            describe(`${name} element properties`, () => {
                const permuted = permuteElementProperties(ordered, permute, []) as Json
                const period = (permuted['Period'] as Json[])[0]
                const adaptationSet = (period['AdaptationSet'] as Json[])[0]
                const representation = (adaptationSet['Representation'] as Json[])[0]
                const segmentTemplate = adaptationSet['SegmentTemplate'] as Json

                it('should use an input that is not in schema order at every level', () => {
                    const elementKeys = (obj: Json) => Object.keys(obj).filter(key => isElementValue(obj[key]))

                    for (const [actual, original] of [
                        [permuted, ordered],
                        [period, (ordered['Period'] as Json[])[0]],
                        [adaptationSet, (((ordered['Period'] as Json[])[0])['AdaptationSet'] as Json[])[0]],
                    ]) {
                        expect(elementKeys(actual)).not.toEqual(elementKeys(original))
                    }
                    expect(elementKeys(representation)[0]).not.toBe('EssentialProperty')
                    expect(elementKeys(segmentTemplate)[0]).not.toBe('Initialization')
                    if (name !== 'reversed') {
                        return
                    }
                    // MPD: Period and UTCTiming before BaseURL/ProgramInformation
                    expect(elementKeys(permuted).indexOf('Period')).toBeLessThan(elementKeys(permuted).indexOf('ProgramInformation'))
                    expect(elementKeys(permuted).indexOf('UTCTiming')).toBeLessThan(elementKeys(permuted).indexOf('Period'))
                    // Period
                    expect(elementKeys(period).indexOf('AdaptationSet')).toBeLessThan(elementKeys(period).indexOf('BaseURL'))
                    // AdaptationSet: inherited (RepresentationBaseType) and own elements mixed
                    expect(elementKeys(adaptationSet).indexOf('Representation')).toBeLessThan(elementKeys(adaptationSet).indexOf('ContentProtection'))
                    expect(elementKeys(adaptationSet).indexOf('Role')).toBeLessThan(elementKeys(adaptationSet).indexOf('SupplementalProperty'))
                    // Representation
                    expect(elementKeys(representation).indexOf('SegmentTemplate')).toBeLessThan(elementKeys(representation).indexOf('EssentialProperty'))
                    // SegmentTemplate with SegmentTimeline
                    expect(elementKeys(segmentTemplate).indexOf('SegmentTimeline')).toBeLessThan(elementKeys(segmentTemplate).indexOf('Initialization'))
                })

                it('should produce XSD-valid XML', () => {
                    const result = converter.convertWithValidation(permuted)

                    expect(result.jsonSchemaErrors).toBeUndefined()
                    expect(result.xsdErrors).toBeUndefined()
                    expect(result.success).toBe(true)
                })

                it('should produce the same output as for schema-ordered properties', () => {
                    expect(converter.convert(permuted)).toBe(orderedXml)
                })
            })
        }
    })

    describe('Array item order', () => {
        const xml = converter.convert(permuteElementProperties(schemaOrderedDocument(), reverse, []) as Json)

        it('should preserve the order of Period elements', () => {
            expectInOrder(xml, ['<Period id="p0"', '<Period id="p2"', '<Period id="p1"'])
        })

        it('should preserve the order of S elements', () => {
            expectInOrder(xml, ['<S t="0" d="3000"', '<S d="1000" r="2"', '<S d="2000"'])
            expect(xml.match(/<S d="2000"/g)).toHaveLength(2)
        })

        it('should preserve the order of other repeated elements', () => {
            expectInOrder(xml, ['https://a.example.com/', 'https://b.example.com/'])
            expectInOrder(xml, ['<Event presentationTime="0" id="2"', '<Event presentationTime="1000" id="0"', '<Event presentationTime="2000" id="1"'])
            expectInOrder(xml, ['<Representation id="v1"', '<Representation id="v0"'])
            expectInOrder(xml, ['https://time.example.com/b', 'https://time.example.com/a'])
        })
    })

    describe('Extension elements', () => {
        const extensionDocument = (): Json => ({
            '$ns': {
                'urn:mpeg:cenc:2013': { 'prefix': 'cenc', 'attributes': ['default_KID'] },
                'urn:example:vendor': 'vendor',
            },
            'vendor': { 'Document': { 'version': '1' } },
            'profiles': 'urn:mpeg:dash:profile:isoff-live:2011',
            'type': 'static',
            'mediaPresentationDuration': 'PT10S',
            'minBufferTime': 'PT2S',
            'UTCTiming': [{ 'schemeIdUri': 'urn:mpeg:dash:utc:direct:2014', 'value': '2026-01-01T00:00:00Z' }],
            'Period': [{
                'id': 'p0',
                'AdaptationSet': [{
                    'vendor': { 'Info': { 'level': '3' }, 'Note': 'first' },
                    'id': 1,
                    'mimeType': 'video/mp4',
                    'codecs': 'avc1.64001f',
                    'Representation': [{ 'id': 'v1', 'bandwidth': 1000000 }],
                    'SegmentTemplate': { 'timescale': 1000, 'duration': 2000, 'media': 'v-$Number$.m4s', 'initialization': 'v-init.mp4' },
                    'Role': [{ 'schemeIdUri': 'urn:mpeg:dash:role:2011', 'value': 'main' }],
                    'ContentProtection': [{
                        'cenc': { 'pssh': 'AAAAGHBzc2gAAAAAEHfv7MCyTQKs4zweUuL7SwAAAAA=', 'default_KID': '10000000-1000-1000-1000-100000000001' },
                        'vendor': { 'License': { 'url': 'https://license.example.com/' } },
                        'schemeIdUri': 'urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed',
                        'value': 'Widevine',
                    }],
                }],
            }],
        })

        it('should produce XSD-valid XML when extension content precedes DASH children', () => {
            const result = converter.convertWithValidation(extensionDocument())

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)
        })

        it('should emit extension elements after all DASH children when the wildcard is last', () => {
            const xml = converter.convert(extensionDocument())

            // MPDtype: xs:any is the last particle
            expectInOrder(xml, ['<Period', '<UTCTiming', '<vendor:Document', '</MPD>'])
        })

        it('should emit extension elements at the wildcard position of an inherited content model', () => {
            const xml = converter.convert(extensionDocument())

            // AdaptationSetType extends RepresentationBaseType: xs:any follows the
            // inherited elements and precedes the elements of the extension
            expectInOrder(xml, [
                '<AdaptationSet', '<ContentProtection', '</ContentProtection>',
                '<vendor:Info', '<vendor:Note', '<Role', '<SegmentTemplate', '<Representation',
            ])
        })

        it('should keep the relative property order of extension elements', () => {
            const xml = converter.convert(extensionDocument())

            expectInOrder(xml, ['<ContentProtection', 'cenc:default_KID=', '<cenc:pssh', '<vendor:License', '</ContentProtection>'])
        })
    })

    describe('Repeated extension elements', () => {
        it('should emit every item of an extension array at the wildcard position', () => {
            const xml = converter.convert({
                '$ns': { 'urn:example:vendor': 'vendor' },
                'profiles': 'urn:mpeg:dash:profile:isoff-on-demand:2011',
                'minBufferTime': 'PT2S',
                'Period': [{
                    'id': 'p0',
                    'AdaptationSet': [{
                        'Representation': [{ 'id': 'v1', 'bandwidth': 1000000 }],
                        'vendor': { 'Item': ['one', 'two'] },
                        'Role': [{ 'schemeIdUri': 'urn:mpeg:dash:role:2011', 'value': 'main' }],
                        'id': 1,
                    }],
                }],
            })

            expectInOrder(xml, [
                '<AdaptationSet', '<vendor:Item>one</vendor:Item>', '<vendor:Item>two</vendor:Item>',
                '<Role', '<Representation',
            ])
        })
    })

    describe('Unknown content', () => {
        it('should keep the position of DASH child elements unknown to the schema type', () => {
            const xml = converter.convert({
                'profiles': 'test',
                'minBufferTime': 'PT2S',
                'Period': [{
                    'id': 'p0',
                    'UnknownFirst': { 'a': '1' },
                    'AdaptationSet': [{ 'id': 1 }],
                    'UnknownMiddle': [{ 'b': '2' }, { 'b': '3' }],
                    'BaseURL': [{ '$value': 'p0/' }],
                }],
            })

            expectInOrder(xml, ['<UnknownFirst', '<BaseURL', '<UnknownMiddle b="2"', '<UnknownMiddle b="3"', '<AdaptationSet'])
        })

        it('should keep property order below elements of unknown type', () => {
            const xml = converter.convert({
                'profiles': 'test',
                'minBufferTime': 'PT2S',
                'Period': [{
                    'id': 'p0',
                    'Unknown': { 'Representation': [{ 'id': 'r' }], 'BaseURL': [{ '$value': 'u/' }] },
                }],
            })

            expectInOrder(xml, ['<Unknown', '<Representation', '<BaseURL'])
        })

        it('should keep property order when the JSON Schema is not available', () => {
            const noSchema = new JsonToXmlConverter({ jsonSchemaPath: path.join(__dirname, 'does-not-exist.schema.json') })
            const xml = noSchema.convert({
                'profiles': 'test',
                'minBufferTime': 'PT2S',
                'Period': [{ 'id': 'p0', 'AdaptationSet': [{ 'id': 1 }], 'BaseURL': [{ '$value': 'p0/' }] }],
            })

            expectInOrder(xml, ['<Period', '<AdaptationSet', '<BaseURL'])
        })
    })

    describe('Event text content', () => {
        it('should keep the position of text content of Event', () => {
            const event = (properties: Json): Json => ({
                'profiles': 'test',
                'minBufferTime': 'PT2S',
                'Period': [{
                    'id': 'p0',
                    'EventStream': [{ 'schemeIdUri': 'urn:example:events', 'Event': [properties] }],
                }],
            })

            const textFirst = converter.convert(event({
                'id': 1,
                '$value': 'payload',
                'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:s' }],
            }))
            const textLast = converter.convert(event({
                'id': 1,
                'SupplementalProperty': [{ 'schemeIdUri': 'urn:example:s' }],
                '$value': 'payload',
            }))

            expectInOrder(textFirst, ['<Event', 'payload', '<SupplementalProperty', '</Event>'])
            expectInOrder(textLast, ['<Event', '<SupplementalProperty', 'payload', '</Event>'])
        })
    })

    describe('Round trip of existing samples', () => {
        const validator = new RoundTripValidator({
            skipXsdValidation: true,
            skipJsonSchemaValidation: true,
        })

        for (const filename of ['example_G1.mpd', 'example_G2.mpd', 'example_G3.mpd']) {
            const filePath = path.join(EXAMPLES_DIR, filename)

            it.skipIf(!fs.existsSync(filePath))(`should round-trip ${filename} with unchanged element order`, () => {
                const result = validator.validateFile(filePath)

                expect(result.success).toBe(true)
                expect(result.regeneratedMpd).toBeDefined()
                expect(elementNames(result.regeneratedMpd!)).toEqual(elementNames(fs.readFileSync(filePath, 'utf-8')))
            })
        }
    })
})
