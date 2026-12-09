/**
 * Regression tests for element payload conversion in PatchConverter (issue #25)
 *
 * An element payload of an XML patch must be converted with the MPD JSON
 * mapping (arrays, type coercion) and must not carry the DASH namespace
 * declaration of the payload element as an `xmlns` property.
 */

import { describe, it, expect, beforeAll } from 'vitest'
import * as path from 'path'
import * as fs from 'fs'
import Ajv2020 from 'ajv/dist/2020'
import addFormats from 'ajv-formats'
import { PatchConverter } from '../patch-converter'
import { PatchApplicator } from '../patch-applicator'

const SCHEMA_PATH = path.join(__dirname, '..', '..', '..', 'schemas', 'json', 'dash-mpd.schema.json')

const PATCH_HEAD =
    '<Patch xmlns="urn:mpeg:dash:schema:mpd-patch:2020" mpdId="m" ' +
    'originalPublishTime="2026-01-15T12:00:00Z" publishTime="2026-01-15T12:00:02Z">'
const PATCH_TAIL = '</Patch>'
const DASH_NS = 'xmlns="urn:mpeg:dash:schema:mpd:2011"'

const REPRO_XML_PATCH = `${PATCH_HEAD}
  <replace sel="/MPD/PatchLocation[1]"><PatchLocation ${DASH_NS} ttl="60">patch.mpp?t=2</PatchLocation></replace>
  <add sel="/MPD/Period[@id='1']/AdaptationSet[@id='1']/SegmentTemplate/SegmentTimeline"><S ${DASH_NS} t="4000" d="2000"/></add>
  <add sel="/MPD"><Period ${DASH_NS} id="2" start="PT3600S"><AdaptationSet id="1" mimeType="video/mp4"><Representation id="v1" bandwidth="1000000"/></AdaptationSet></Period></add>
${PATCH_TAIL}`

const REPRO_JSON_PATCH = {
    mpdId: 'm',
    publishTime: '2026-01-15T12:00:02Z',
    originalPublishTime: '2026-01-15T12:00:00Z',
    operations: [
        {
            replace: {
                sel: '/MPD/PatchLocation[1]',
                PatchLocation: { $value: 'patch.mpp?t=2', ttl: 60 },
            },
        },
        {
            add: {
                sel: "/MPD/Period[@id='1']/AdaptationSet[@id='1']/SegmentTemplate/SegmentTimeline",
                S: { t: 4000, d: 2000 },
            },
        },
        {
            add: {
                sel: '/MPD',
                Period: {
                    id: '2',
                    start: 'PT3600S',
                    AdaptationSet: [
                        {
                            id: 1,
                            mimeType: 'video/mp4',
                            Representation: [{ id: 'v1', bandwidth: 1000000 }],
                        },
                    ],
                },
            },
        },
    ],
}

const BASE_MPD: Record<string, unknown> = {
    id: 'm',
    profiles: 'urn:mpeg:dash:profile:isoff-live:2011',
    type: 'dynamic',
    availabilityStartTime: '2026-01-15T00:00:00Z',
    publishTime: '2026-01-15T12:00:00Z',
    minBufferTime: 'PT2S',
    PatchLocation: [{ $value: 'patch.mpp?t=1', ttl: 60 }],
    Period: [
        {
            id: '1',
            start: 'PT0S',
            AdaptationSet: [
                {
                    id: 1,
                    mimeType: 'video/mp4',
                    SegmentTemplate: {
                        timescale: 1000,
                        media: 'v-$Time$.m4s',
                        initialization: 'v-init.mp4',
                        SegmentTimeline: {
                            S: [
                                { t: 0, d: 2000 },
                                { t: 2000, d: 2000 },
                            ],
                        },
                    },
                    Representation: [{ id: 'v0', bandwidth: 500000 }],
                },
            ],
        },
    ],
}

/** Collect the JSON paths of all properties named `xmlns` (or `xmlns:*`). */
function findXmlnsProperties(value: unknown, at = '$'): string[] {
    if (Array.isArray(value)) {
        return value.flatMap((item, i) => findXmlnsProperties(item, `${at}[${i}]`))
    }
    if (typeof value !== 'object' || value === null) return []
    return Object.entries(value).flatMap(([key, child]) => [
        ...(key === 'xmlns' || key.startsWith('xmlns:') ? [`${at}.${key}`] : []),
        ...findXmlnsProperties(child, `${at}.${key}`),
    ])
}

function baseMpd(): Record<string, unknown> {
    return JSON.parse(JSON.stringify(BASE_MPD))
}

describe('PatchConverter element payloads (issue #25)', () => {
    let converter: PatchConverter
    let applicator: PatchApplicator
    let validate: any

    const expectValidMpd = (mpd: unknown) => {
        const valid = validate(mpd)
        expect(validate.errors ?? []).toEqual([])
        expect(valid).toBe(true)
    }

    beforeAll(() => {
        converter = new PatchConverter()
        applicator = new PatchApplicator(SCHEMA_PATH)

        // Same custom formats as MPDConverter registers for dash-mpd.schema.json
        const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: true })
        addFormats(ajv)
        ajv.addFormat('iso-duration', {
            type: 'string',
            validate: (str: string) =>
                /^-?P(?!$)(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?!$)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$|^-?P(\d+)W$/.test(str),
        })
        ajv.addFormat('iso-date-time', {
            type: 'string',
            validate: (str: string) =>
                /^-?\d{4,}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(str),
        })
        ajv.addFormat('iso-time', {
            type: 'string',
            validate: (str: string) =>
                /^\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(str),
        })
        validate = ajv.compile(JSON.parse(fs.readFileSync(SCHEMA_PATH, 'utf-8')))
    })

    it('base MPD fixture is schema-valid', () => {
        expectValidMpd(baseMpd())
    })

    describe('repro patch', () => {
        it('should not emit the DASH namespace declaration as a property', () => {
            const patch = converter.convert(REPRO_XML_PATCH)
            expect(findXmlnsProperties(patch)).toEqual([])
            expect(JSON.stringify(patch)).not.toContain('xmlns')
        })

        it('should convert a simpleContent element payload', () => {
            const op = converter.convert(REPRO_XML_PATCH).operations[0].replace!
            expect(op).toEqual({
                sel: '/MPD/PatchLocation[1]',
                PatchLocation: { $value: 'patch.mpp?t=2', ttl: 60 },
            })
        })

        it('should keep a single added element as an object with coerced types', () => {
            const op = converter.convert(REPRO_XML_PATCH).operations[1].add!
            expect(op.S).toEqual({ t: 4000, d: 2000 })
        })

        it('should apply the array rule and type coercion to nested payload content', () => {
            const op = converter.convert(REPRO_XML_PATCH).operations[2].add!
            expect(op.sel).toBe('/MPD')
            expect(op.Period).toEqual({
                id: '2',
                start: 'PT3600S',
                AdaptationSet: [
                    {
                        id: 1,
                        mimeType: 'video/mp4',
                        Representation: [{ id: 'v1', bandwidth: 1000000 }],
                    },
                ],
            })
        })

        it('should equal the same change authored directly as a JSON patch', () => {
            expect(converter.convert(REPRO_XML_PATCH)).toEqual(REPRO_JSON_PATCH)
        })

        it('should produce a schema-valid MPD when applied', () => {
            const result = applicator.apply(baseMpd(), converter.convert(REPRO_XML_PATCH) as any)

            expect(result.success).toBe(true)
            expect(result.operationsApplied).toBe(3)
            expect(findXmlnsProperties(result.mpd)).toEqual([])
            expectValidMpd(result.mpd)

            const mpd = result.mpd as any
            expect(mpd.PatchLocation).toEqual([{ $value: 'patch.mpp?t=2', ttl: 60 }])
            expect(mpd.Period).toHaveLength(2)
            expect(mpd.Period[0].AdaptationSet[0].SegmentTemplate.SegmentTimeline.S).toEqual([
                { t: 0, d: 2000 },
                { t: 2000, d: 2000 },
                { t: 4000, d: 2000 },
            ])
            expect(Array.isArray(mpd.Period[1].AdaptationSet)).toBe(true)
            expect(Array.isArray(mpd.Period[1].AdaptationSet[0].Representation)).toBe(true)
        })

        it('should patch the MPD identically to the directly authored JSON patch', () => {
            const fromXml = applicator.apply(baseMpd(), converter.convert(REPRO_XML_PATCH) as any)
            const fromJson = applicator.apply(baseMpd(), REPRO_JSON_PATCH as any)

            expect(fromXml.success).toBe(true)
            expect(fromJson.success).toBe(true)
            expect(fromXml.mpd).toEqual(fromJson.mpd)
        })
    })

    describe('adding an AdaptationSet', () => {
        const ADAPTATION_SET =
            `<AdaptationSet ${DASH_NS} id="2" mimeType="audio/mp4" lang="en">` +
            '<Role schemeIdUri="urn:mpeg:dash:role:2011" value="main"/>' +
            '<Representation id="a1" bandwidth="64000"/>' +
            '<Representation id="a2" bandwidth="128000"/>' +
            '</AdaptationSet>'
        const EXPECTED = {
            id: 2,
            mimeType: 'audio/mp4',
            lang: 'en',
            Role: [{ schemeIdUri: 'urn:mpeg:dash:role:2011', value: 'main' }],
            Representation: [
                { id: 'a1', bandwidth: 64000 },
                { id: 'a2', bandwidth: 128000 },
            ],
        }

        it('should convert and apply an append to the parent Period', () => {
            const patch = converter.convert(
                `${PATCH_HEAD}<add sel="/MPD/Period[@id='1']">${ADAPTATION_SET}</add>${PATCH_TAIL}`,
            )
            expect(findXmlnsProperties(patch)).toEqual([])
            expect(patch.operations[0].add!.AdaptationSet).toEqual(EXPECTED)

            const result = applicator.apply(baseMpd(), patch as any)
            expect(result.success).toBe(true)
            expectValidMpd(result.mpd)
            const sets = (result.mpd as any).Period[0].AdaptationSet
            expect(sets).toHaveLength(2)
            expect(sets[1]).toEqual(EXPECTED)
        })

        it('should convert and apply an insertion relative to a sibling', () => {
            const patch = converter.convert(
                `${PATCH_HEAD}<add sel="/MPD/Period[@id='1']/AdaptationSet[1]" pos="before">${ADAPTATION_SET}</add>${PATCH_TAIL}`,
            )
            expect(findXmlnsProperties(patch)).toEqual([])
            expect(patch.operations[0].add!.pos).toBe('before')
            expect(patch.operations[0].add!.AdaptationSet).toEqual(EXPECTED)

            const result = applicator.apply(baseMpd(), patch as any)
            expect(result.success).toBe(true)
            expectValidMpd(result.mpd)
            const sets = (result.mpd as any).Period[0].AdaptationSet
            expect(sets).toHaveLength(2)
            expect(sets[0]).toEqual(EXPECTED)
            expect(sets[1].id).toBe(1)
        })
    })

    describe('adding a Representation', () => {
        const XML =
            `${PATCH_HEAD}<add sel="/MPD/Period[@id='1']/AdaptationSet[@id='1']">` +
            `<Representation ${DASH_NS} id="v1" bandwidth="1000000" width="1280" height="720" codecs="avc1.64001f">` +
            '<SupplementalProperty schemeIdUri="urn:example:prop" value="1"/>' +
            '</Representation>' +
            `</add>${PATCH_TAIL}`
        const EXPECTED = {
            id: 'v1',
            bandwidth: 1000000,
            width: 1280,
            height: 720,
            codecs: 'avc1.64001f',
            SupplementalProperty: [{ schemeIdUri: 'urn:example:prop', value: '1' }],
        }

        it('should convert with coerced types and nested arrays', () => {
            const patch = converter.convert(XML)
            expect(findXmlnsProperties(patch)).toEqual([])
            expect(patch.operations[0].add!.Representation).toEqual(EXPECTED)
        })

        it('should produce a schema-valid MPD when applied', () => {
            const result = applicator.apply(baseMpd(), converter.convert(XML) as any)
            expect(result.success).toBe(true)
            expect(findXmlnsProperties(result.mpd)).toEqual([])
            expectValidMpd(result.mpd)
            const reps = (result.mpd as any).Period[0].AdaptationSet[0].Representation
            expect(reps).toHaveLength(2)
            expect(reps[1]).toEqual(EXPECTED)
        })
    })
})
