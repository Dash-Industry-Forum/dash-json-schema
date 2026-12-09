/**
 * Regression tests for XML -> JSON type coercion
 *
 * - Attributes declared inside anonymous (inline) complex types (issue #23)
 * - xs:double / xs:float attributes in exponent notation (issue #22, exponent part only)
 */

import { describe, it, expect } from 'vitest'
import { execSync } from 'child_process'
import * as fs from 'fs'
import * as path from 'path'
import { MPDConverter } from '../mpd-converter'
import { RoundTripValidator } from '../round-trip-validator'
import { SchemaAnalyzer } from '../schema-analyzer'

const JSON_SCHEMA_PATH = path.join(__dirname, '..', '..', '..', 'schemas', 'json', 'dash-mpd.schema.json')

// XSD validation needs xmllint; use it when available so the inputs are proven XSD-valid
const hasXmllint = (() => {
    try {
        execSync('xmllint --version', { stdio: 'pipe' })
        return true
    } catch {
        return false
    }
})()

/** Wrap AdaptationSet content in a minimal MPD */
function mpd(adaptationSetContent: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static" mediaPresentationDuration="PT30S" minBufferTime="PT2S">
  <Period id="p0">
    <AdaptationSet id="1" mimeType="video/mp4">
      ${adaptationSetContent}
    </AdaptationSet>
  </Period>
</MPD>`
}

function adaptationSet(json: Record<string, unknown> | undefined): any {
    return (json!['Period'] as any[])[0]['AdaptationSet'][0]
}

describe('Type coercion', () => {
    // Full pipeline: XSD validation (when xmllint is present) and JSON Schema validation
    const converter = new MPDConverter({ skipXsdValidation: !hasXmllint })
    const roundTrip = new RoundTripValidator({ skipXsdValidation: !hasXmllint })

    // For values whose JSON representation is not schema-valid today (INF/NaN, out of range)
    const lenientConverter = new MPDConverter({ skipXsdValidation: !hasXmllint, skipJsonSchemaValidation: true })
    const lenientRoundTrip = new RoundTripValidator({ skipXsdValidation: !hasXmllint, skipJsonSchemaValidation: true })

    describe('Attributes of anonymous complex types (issue #23)', () => {
        it('should coerce all attributes of ContentPopularityRate/PR and produce schema-valid JSON', () => {
            const xml = mpd(`<ContentPopularityRate source="content"><PR popularityRate="5" start="0" r="1"/></ContentPopularityRate>
      <Representation id="v1" bandwidth="1000000"/>`)

            const result = converter.convert(xml)

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)

            const pr = adaptationSet(result.json)['ContentPopularityRate'][0]['PR']
            expect(pr).toEqual([{ popularityRate: 5, start: 0, r: 1 }])

            // Period@start (xs:duration) has the same name and must stay a string
            const withPeriodStart = converter.convert(xml.replace('<Period id="p0">', '<Period id="p0" start="PT0S">'))
            expect(withPeriodStart.success).toBe(true)
            expect((withPeriodStart.json!['Period'] as any[])[0]['start']).toBe('PT0S')

            expect(roundTrip.validate(xml).success).toBe(true)
        })

        it('should coerce attributes of FailoverContent/FCS and SegmentTimeline/S', () => {
            const xml = mpd(`<Representation id="v1" bandwidth="1000000">
        <SegmentTemplate timescale="1000" media="seg-$Time$.m4s" initialization="init.mp4">
          <FailoverContent valid="true"><FCS t="0" d="4000"/></FailoverContent>
          <SegmentTimeline><S t="0" d="2000" r="14"/></SegmentTimeline>
        </SegmentTemplate>
      </Representation>`)

            const result = converter.convert(xml)

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)

            const template = adaptationSet(result.json)['Representation'][0]['SegmentTemplate']
            expect(template['SegmentTimeline']['S']).toEqual([{ t: 0, d: 2000, r: 14 }])
            expect(template['FailoverContent']['FCS']).toEqual([{ t: 0, d: 4000 }])

            expect(roundTrip.validate(xml).success).toBe(true)
        })

        it('should resolve every attribute of every anonymous complex type in the schema to its declared type', () => {
            const schema = JSON.parse(fs.readFileSync(JSON_SCHEMA_PATH, 'utf-8'))
            const analyzer = new SchemaAnalyzer(JSON_SCHEMA_PATH)
            const checked: string[] = []

            // Collect inline (non-$ref) object schemas together with the element name declaring them
            const visit = (node: any): void => {
                if (!node || typeof node !== 'object') return
                for (const [elementName, propSchema] of Object.entries<any>(node.properties ?? {})) {
                    const inline = propSchema?.type === 'array' ? propSchema.items : propSchema
                    if (!inline || inline.$ref || !inline.properties) continue

                    for (const [attrName, attrSchema] of Object.entries<any>(inline.properties)) {
                        if (attrSchema['x-xml-attribute'] !== true || typeof attrSchema.type !== 'string') continue
                        const typeInfo = analyzer.getAttributeType(attrName, elementName)
                        expect(typeInfo?.jsonType, `${elementName}@${attrName}`).toBe(attrSchema.type)
                        checked.push(`${elementName}@${attrName}`)
                    }
                    visit(inline)
                }
                for (const keyword of ['allOf', 'anyOf', 'oneOf']) {
                    for (const sub of node[keyword] ?? []) visit(sub)
                }
            }
            for (const def of Object.values<any>(schema.$defs)) visit(def)

            // Guard against the walk silently finding nothing
            expect(checked).toContain('PR@start')
            expect(checked).toContain('FCS@t')
            expect(checked).toContain('S@t')
        })
    })

    describe('xs:double in exponent notation (issue #22)', () => {
        const template = (ato: string) =>
            mpd(`<SegmentTemplate media="seg-$Number$.m4s" initialization="init.mp4" duration="2" availabilityTimeOffset="${ato}"/>
      <Representation id="v1" bandwidth="1000000"/>`)

        const cases: Array<[string, number]> = [
            ['1.5E1', 15],
            ['1.5e1', 15],
            ['1e-3', 0.001],
            ['2.5E+2', 250],
            ['-1.5E1', -15],
            ['+5', 5],
            ['+1.5E1', 15],
            ['+.5', 0.5],
            ['.5', 0.5],
            ['5.', 5],
            ['5.0', 5],
            ['15', 15],
        ]

        it.each(cases)('should convert availabilityTimeOffset="%s" to the number %d', (lexical, expected) => {
            const xml = template(lexical)
            const result = converter.convert(xml)

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)

            const value = adaptationSet(result.json)['SegmentTemplate']['availabilityTimeOffset']
            expect(typeof value).toBe('number')
            expect(value).toBe(expected)

            expect(roundTrip.validate(xml).success).toBe(true)
        })

        // The JSON representation of INF, -INF and NaN is an open Working Group decision
        // (pending issue #22). Until it is resolved these values keep their current
        // behaviour: they are passed through unchanged as strings.
        it.each(['INF', '-INF', 'NaN'])('should leave availabilityTimeOffset="%s" unchanged as a string (pending issue #22)', (lexical) => {
            const xml = template(lexical)
            const result = lenientConverter.convert(xml)

            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)
            expect(adaptationSet(result.json)['SegmentTemplate']['availabilityTimeOffset']).toBe(lexical)

            expect(lenientRoundTrip.validate(xml).success).toBe(true)
        })

        it('should leave a literal outside the finite double range unchanged as a string (pending issue #22)', () => {
            const result = lenientConverter.convert(template('1E400'))

            expect(result.success).toBe(true)
            expect(adaptationSet(result.json)['SegmentTemplate']['availabilityTimeOffset']).toBe('1E400')
        })
    })

    describe('String-typed attributes that look numeric', () => {
        it('should keep frameRate, Representation@id and similar values as strings', () => {
            const xml = mpd(`<Representation id="1e3" bandwidth="1000000" frameRate="30/1" sar="1:1" codecs="avc1.640028"/>
      <Representation id="1.5E1" bandwidth="2000000" frameRate="30"/>
      <Representation id="15" bandwidth="3000000"/>`)

            const result = converter.convert(xml)

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.xsdErrors).toBeUndefined()
            expect(result.success).toBe(true)

            const reps = adaptationSet(result.json)['Representation']
            expect(reps[0]['id']).toBe('1e3')
            expect(reps[0]['frameRate']).toBe('30/1')
            expect(reps[0]['sar']).toBe('1:1')
            expect(reps[1]['id']).toBe('1.5E1')
            expect(reps[1]['frameRate']).toBe('30')
            expect(reps[2]['id']).toBe('15')
            expect(reps[0]['bandwidth']).toBe(1000000)

            expect(roundTrip.validate(xml).success).toBe(true)
        })
    })
})
