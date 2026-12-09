/**
 * Tests for JSON Schema completeness against DASH-MPD.xsd
 *
 * Verifies that every element and attribute declared in a named complex type
 * of the XSD is present as a property of the generated JSON Schema type,
 * including elements declared in an xs:choice nested inside an xs:sequence
 * (EventType: SelectionInfo, ServiceDescription, InsertPresentation,
 * ReplacePresentation).
 */

import { describe, it, expect, beforeAll } from 'vitest'
import * as fs from 'fs'
import * as path from 'path'
import { execSync } from 'child_process'
import Ajv2020 from 'ajv/dist/2020'
import { XMLParser } from 'fast-xml-parser'
import { JSONSchemaGenerator } from '../json-schema-generator'
import { MPDConverter } from '../mpd-converter'
import { JSONSchema } from '../types'

const MPD_XSD = path.join(__dirname, '..', '..', '..', 'schemas', 'xsd', 'DASH-MPD.xsd')

type XmlNode = Record<string, unknown>

function asArray(value: unknown): XmlNode[] {
    if (value === undefined || value === null) return []
    return (Array.isArray(value) ? value : [value]).filter(
        (v): v is XmlNode => typeof v === 'object' && v !== null
    )
}

function localName(name: string): string {
    return name.split(':').pop()!
}

/**
 * Collect the names of all elements and non-prohibited attributes declared
 * anywhere inside an XSD node (sequence/choice/all nesting, extensions and
 * restrictions), without descending into the content of child elements.
 */
function collectDeclaredNames(node: XmlNode, names: Set<string>): void {
    for (const [key, value] of Object.entries(node)) {
        if (key.startsWith('@_') || key === '#text' || key === 'xs:annotation') continue

        for (const child of asArray(value)) {
            if (key === 'xs:element' || key === 'xs:attribute') {
                if (key === 'xs:attribute' && child['@_use'] === 'prohibited') continue
                const name = (child['@_name'] ?? child['@_ref']) as string | undefined
                if (name) names.add(localName(name))
            } else {
                collectDeclaredNames(child, names)
            }
        }
    }
}

/**
 * Collect the property names of a schema, following $ref and allOf.
 */
function collectPropertyNames(
    schema: JSONSchema,
    root: JSONSchema,
    names = new Set<string>(),
    visited = new Set<string>()
): Set<string> {
    if (schema.$ref) {
        const refName = schema.$ref.replace('#/$defs/', '')
        if (!visited.has(refName) && root.$defs?.[refName]) {
            visited.add(refName)
            collectPropertyNames(root.$defs[refName], root, names, visited)
        }
    }
    for (const sub of schema.allOf ?? []) {
        collectPropertyNames(sub, root, names, visited)
    }
    for (const name of Object.keys(schema.properties ?? {})) {
        names.add(name)
    }
    return names
}

/**
 * Collect the names of all $defs reachable from the schema root via $ref.
 */
function collectReachableDefs(root: JSONSchema): Set<string> {
    const reachable = new Set<string>()
    const visit = (node: unknown): void => {
        if (Array.isArray(node)) {
            node.forEach(visit)
            return
        }
        if (typeof node !== 'object' || node === null) return
        for (const [key, value] of Object.entries(node)) {
            if (key === '$defs') continue
            if (key === '$ref' && typeof value === 'string' && value.startsWith('#/$defs/')) {
                const refName = value.replace('#/$defs/', '')
                if (!reachable.has(refName)) {
                    reachable.add(refName)
                    visit(root.$defs?.[refName])
                }
            } else {
                visit(value)
            }
        }
    }
    visit(root)
    return reachable
}

function hasXmllint(): boolean {
    try {
        execSync('xmllint --version', { stdio: 'ignore' })
        return true
    } catch {
        return false
    }
}

function mpdWithEvents(events: unknown[]): Record<string, unknown> {
    return {
        profiles: 'urn:mpeg:dash:profile:isoff-live:2011',
        minBufferTime: 'PT2S',
        Period: [
            {
                id: 'p0',
                EventStream: [{ schemeIdUri: 'urn:example:events', Event: events }],
            },
        ],
    }
}

function xmlWithEvents(events: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"
     profiles="urn:mpeg:dash:profile:isoff-live:2011"
     type="static"
     mediaPresentationDuration="PT30S"
     minBufferTime="PT2S">
  <Period id="p0">
    <EventStream schemeIdUri="urn:example:events">
      ${events}
    </EventStream>
  </Period>
</MPD>`
}

describe('MPD Schema Completeness', () => {
    let schema: JSONSchema
    let validate: (data: unknown) => boolean
    let errorPaths: () => string[]

    beforeAll(() => {
        // Same configuration as "npm run generate-schema"
        const generator = new JSONSchemaGenerator({ markAttributes: true })
        schema = generator.generateFromFile(MPD_XSD)

        const ajv = new Ajv2020({ allErrors: true, strict: false, validateFormats: false })
        const compiled = ajv.compile(schema)
        validate = (data) => compiled(data) as boolean
        errorPaths = () => (compiled.errors ?? []).map((e) => e.instancePath)
    })

    describe('XSD declarations', () => {
        it('should map every declared element and attribute of every named complex type to a property', () => {
            const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' })
            const xsd = parser.parse(fs.readFileSync(MPD_XSD, 'utf-8'))
            const complexTypes = asArray(xsd['xs:schema']['xs:complexType'])
            expect(complexTypes.length).toBeGreaterThan(50)

            const missing: string[] = []
            let checked = 0
            for (const complexType of complexTypes) {
                const typeName = complexType['@_name'] as string
                const declared = new Set<string>()
                collectDeclaredNames(complexType, declared)
                if (declared.size === 0) continue

                const typeSchema = schema.$defs?.[typeName]
                if (!typeSchema) {
                    missing.push(`${typeName} (no $defs entry)`)
                    continue
                }
                const properties = collectPropertyNames(typeSchema, schema)
                for (const name of declared) {
                    checked++
                    if (!properties.has(name)) missing.push(`${typeName}/${name}`)
                }
            }

            expect(checked).toBeGreaterThan(300)
            expect(missing).toEqual([])
        })

        it('should collect elements of a choice nested in a sequence from the XSD', () => {
            // Guards the test above against a walk that silently skips nested choices
            const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' })
            const xsd = parser.parse(fs.readFileSync(MPD_XSD, 'utf-8'))
            const eventType = asArray(xsd['xs:schema']['xs:complexType']).find(
                (t) => t['@_name'] === 'EventType'
            )!
            const declared = new Set<string>()
            collectDeclaredNames(eventType, declared)

            for (const name of ['SelectionInfo', 'ServiceDescription', 'InsertPresentation', 'ReplacePresentation']) {
                expect(declared).toContain(name)
            }
            expect(declared).toContain('SupplementalProperty')
            expect(declared).toContain('presentationTime')
            // use="prohibited"
            expect(declared).not.toContain('messageData')
        })
    })

    describe('EventType choice nested in sequence', () => {
        it('should map the choice members to optional single-object properties', () => {
            const eventType = schema.$defs!['EventType']

            expect(eventType.properties!['SelectionInfo']).toEqual({ $ref: '#/$defs/SelectionInfoType' })
            expect(eventType.properties!['ServiceDescription']).toEqual({ $ref: '#/$defs/ServiceDescriptionType' })
            expect(eventType.properties!['InsertPresentation']).toEqual({ $ref: '#/$defs/AlternativeMPDEventType' })
            expect(eventType.properties!['ReplacePresentation']).toEqual({
                $ref: '#/$defs/AlternativeMPDReplaceEventType',
            })

            for (const name of ['SelectionInfo', 'ServiceDescription', 'InsertPresentation', 'ReplacePresentation']) {
                expect(eventType.required ?? []).not.toContain(name)
            }
        })

        it('should keep the sequence members of EventType as arrays', () => {
            const eventType = schema.$defs!['EventType']
            expect(eventType.properties!['SupplementalProperty'].type).toBe('array')
            expect(eventType.properties!['EssentialProperty'].type).toBe('array')
        })

        it('should list the child elements of EventType in the order of the XSD content model', () => {
            const names = Object.keys(schema.$defs!['EventType'].properties!)
            const children = [
                'SelectionInfo',
                'ServiceDescription',
                'InsertPresentation',
                'ReplacePresentation',
                'SupplementalProperty',
                'EssentialProperty',
            ]
            expect(names.filter((name) => children.includes(name))).toEqual(children)
        })

        it('should generate exactly the committed dash-mpd.schema.json, including property order', () => {
            const committed = fs.readFileSync(
                path.join(__dirname, '..', '..', '..', 'schemas', 'json', 'dash-mpd.schema.json'),
                'utf-8'
            )
            expect(JSON.stringify(schema)).toBe(JSON.stringify(JSON.parse(committed)))
        })

        it('should make AlternativeMPDEventType and AlternativeMPDReplaceEventType reachable from the root', () => {
            const reachable = collectReachableDefs(schema)
            expect(reachable).toContain('EventType')
            expect(reachable).toContain('AlternativeMPDEventType')
            expect(reachable).toContain('AlternativeMPDReplaceEventType')
        })
    })

    describe('Validation of Event content', () => {
        it('should accept an Event without any choice member', () => {
            expect(validate(mpdWithEvents([{ id: 1 }]))).toBe(true)
        })

        it('should accept a valid InsertPresentation', () => {
            const mpd = mpdWithEvents([
                {
                    id: 1,
                    InsertPresentation: { uri: 'https://example.com/alt.mpd', maxDuration: 5000, executeOnce: true },
                },
            ])
            expect(validate(mpd)).toBe(true)
        })

        it('should reject an InsertPresentation with a non-integer maxDuration', () => {
            const mpd = mpdWithEvents([
                { id: 1, InsertPresentation: { uri: 'https://example.com/alt.mpd', maxDuration: 'soon' } },
            ])
            expect(validate(mpd)).toBe(false)
            expect(errorPaths()).toContain('/Period/0/EventStream/0/Event/0/InsertPresentation/maxDuration')
        })

        it('should reject an InsertPresentation without the required uri', () => {
            const mpd = mpdWithEvents([{ id: 1, InsertPresentation: { maxDuration: 5000 } }])
            expect(validate(mpd)).toBe(false)
            expect(errorPaths()).toContain('/Period/0/EventStream/0/Event/0/InsertPresentation')
        })

        it('should accept a valid ReplacePresentation', () => {
            const mpd = mpdWithEvents([
                {
                    id: 1,
                    ReplacePresentation: { uri: 'https://example.com/alt.mpd', returnOffset: 1000, clip: false },
                },
            ])
            expect(validate(mpd)).toBe(true)
        })

        it('should reject a ReplacePresentation with a non-boolean clip', () => {
            const mpd = mpdWithEvents([
                { id: 1, ReplacePresentation: { uri: 'https://example.com/alt.mpd', clip: 'yes' } },
            ])
            expect(validate(mpd)).toBe(false)
            expect(errorPaths()).toContain('/Period/0/EventStream/0/Event/0/ReplacePresentation/clip')
        })

        it('should accept a valid ServiceDescription', () => {
            const mpd = mpdWithEvents([{ id: 1, ServiceDescription: { id: 0, Latency: [{ target: 3000 }] } }])
            expect(validate(mpd)).toBe(true)
        })

        it('should reject a ServiceDescription with a non-integer id', () => {
            const mpd = mpdWithEvents([{ id: 1, ServiceDescription: { id: 'zero' } }])
            expect(validate(mpd)).toBe(false)
            expect(errorPaths()).toContain('/Period/0/EventStream/0/Event/0/ServiceDescription/id')
        })

        it('should reject a SelectionInfo without the required contactURL', () => {
            const mpd = mpdWithEvents([{ id: 1, SelectionInfo: { Selection: [{ parameter: 'p' }] } }])
            expect(validate(mpd)).toBe(false)
            expect(errorPaths()).toContain('/Period/0/EventStream/0/Event/0/SelectionInfo')
        })
    })

    describe('Converter agreement', () => {
        const insertPresentationXml = xmlWithEvents(
            '<Event id="1"><InsertPresentation uri="https://example.com/alt.mpd" maxDuration="5000" executeOnce="true"/></Event>'
        )

        it('should convert an Event with InsertPresentation to JSON that validates against the schema', () => {
            // Validates against the committed schema inside the converter
            const converter = new MPDConverter({ skipXsdValidation: true })
            const result = converter.convert(insertPresentationXml)

            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.success).toBe(true)

            const event = (result.json as any).Period[0].EventStream[0].Event[0]
            expect(event.id).toBe(1)
            expect(event.InsertPresentation).toEqual({
                uri: 'https://example.com/alt.mpd',
                maxDuration: 5000,
                executeOnce: true,
            })

            // ... and against the freshly generated schema
            expect(validate(result.json)).toBe(true)
        })

        it.skipIf(!hasXmllint())('should accept the same Event with XSD validation enabled', () => {
            const converter = new MPDConverter()
            const result = converter.convert(insertPresentationXml)

            expect(result.xsdErrors).toBeUndefined()
            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.success).toBe(true)
        })

        it('should convert every choice member to a single object, as the schema requires', () => {
            const xml = xmlWithEvents(`
      <Event id="1"><SelectionInfo contactURL="https://example.com/contact"><Selection parameter="p"/></SelectionInfo></Event>
      <Event id="2"><ServiceDescription id="0"><Latency target="3000"/></ServiceDescription></Event>
      <Event id="3"><InsertPresentation uri="https://example.com/alt.mpd"/></Event>
      <Event id="4"><ReplacePresentation uri="https://example.com/alt.mpd" returnOffset="1000" clip="false"/></Event>`)
            const converter = new MPDConverter({ skipXsdValidation: !hasXmllint() })
            const result = converter.convert(xml)

            expect(result.xsdErrors).toBeUndefined()
            expect(result.jsonSchemaErrors).toBeUndefined()
            expect(result.success).toBe(true)

            const events = (result.json as any).Period[0].EventStream[0].Event
            expect(events[0].SelectionInfo).toEqual({
                contactURL: 'https://example.com/contact',
                Selection: [{ parameter: 'p' }],
            })
            expect(events[1].ServiceDescription).toEqual({ id: 0, Latency: [{ target: 3000 }] })
            expect(events[2].InsertPresentation).toEqual({ uri: 'https://example.com/alt.mpd' })
            expect(events[3].ReplacePresentation).toEqual({
                uri: 'https://example.com/alt.mpd',
                returnOffset: 1000,
                clip: false,
            })

            expect(validate(result.json)).toBe(true)
        })
    })
})
