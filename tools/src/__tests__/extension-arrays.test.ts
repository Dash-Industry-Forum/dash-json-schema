/**
 * Tests for arrays in extension (non-DASH namespace) content
 *
 * An array value in extension content is always a sequence of repeated child
 * elements. The XSD list-type rule (join items with a space) applies only to
 * DASH attributes/elements whose XSD type is a list.
 */

import { describe, it, expect } from 'vitest'
import { MPDConverter } from '../mpd-converter'
import { JsonToXmlConverter } from '../json-to-xml-converter'
import { RoundTripValidator } from '../round-trip-validator'

const EX_NS = 'urn:example:ext:2026'

/** Build an MPD with the given content inside the AdaptationSet */
function mpdWith(adaptationSetContent: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:ex="${EX_NS}" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" minBufferTime="PT2S" type="static" mediaPresentationDuration="PT10S">
  <Period id="p0">
    <AdaptationSet id="1" mimeType="audio/mp4" audioSamplingRate="44100 48000">
      ${adaptationSetContent}
    </AdaptationSet>
  </Period>
</MPD>`
}

function inProperty(extensionContent: string): string {
    return mpdWith(
        `<SupplementalProperty schemeIdUri="urn:example:p">${extensionContent}</SupplementalProperty>` +
        `<Representation id="r1" bandwidth="64000"/>`
    )
}

function count(haystack: string, needle: string): number {
    return haystack.split(needle).length - 1
}

describe('Arrays in extension content', () => {
    const mpdConverter = new MPDConverter({
        skipXsdValidation: true,
        skipJsonSchemaValidation: true,
    })
    const xmlConverter = new JsonToXmlConverter()
    const validator = new RoundTripValidator({
        skipXsdValidation: true,
        skipJsonSchemaValidation: true,
    })

    function property(json: Record<string, unknown>): any {
        return (json['Period'] as any[])[0]['AdaptationSet'][0]['SupplementalProperty'][0]
    }

    describe('Round-trip of repeated text-only extension elements', () => {
        it('should keep two repeated elements separate', () => {
            const xml = inProperty('<ex:Info><ex:Item>one</ex:Item><ex:Item>two</ex:Item></ex:Info>')

            const result = validator.validate(xml)
            expect(result.comparison?.differences).toBeUndefined()
            expect(result.success).toBe(true)

            expect(property(result.json!).ex).toEqual({ Info: { Item: ['one', 'two'] } })

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:Item>')).toBe(2)
            expect(regenerated).toContain('<ex:Item>one</ex:Item>')
            expect(regenerated).toContain('<ex:Item>two</ex:Item>')
            expect(regenerated).not.toContain('one two')
            expect(regenerated.indexOf('<ex:Item>one</ex:Item>'))
                .toBeLessThan(regenerated.indexOf('<ex:Item>two</ex:Item>'))
        })

        it('should keep three repeated elements separate and in order', () => {
            const xml = inProperty(
                '<ex:Info><ex:Item>one</ex:Item><ex:Item>two</ex:Item><ex:Item>three</ex:Item></ex:Info>'
            )

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            expect(property(result.json!).ex.Info.Item).toEqual(['one', 'two', 'three'])

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:Item>')).toBe(3)
            const one = regenerated.indexOf('<ex:Item>one</ex:Item>')
            const two = regenerated.indexOf('<ex:Item>two</ex:Item>')
            const three = regenerated.indexOf('<ex:Item>three</ex:Item>')
            expect(one).toBeGreaterThan(-1)
            expect(two).toBeGreaterThan(one)
            expect(three).toBeGreaterThan(two)
        })

        it('should keep repeated elements separate one level deeper', () => {
            const xml = inProperty(
                '<ex:Info><ex:Group><ex:Item>one</ex:Item><ex:Item>two</ex:Item></ex:Group></ex:Info>'
            )

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            expect(property(result.json!).ex).toEqual({ Info: { Group: { Item: ['one', 'two'] } } })

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:Group>')).toBe(1)
            expect(count(regenerated, '<ex:Item>')).toBe(2)
            expect(regenerated).toContain('<ex:Item>one</ex:Item>')
            expect(regenerated).toContain('<ex:Item>two</ex:Item>')
        })

        it('should keep repeated elements separate next to an attribute-bearing sibling', () => {
            const xml = inProperty(
                '<ex:Info><ex:Item>one</ex:Item><ex:Item>two</ex:Item><ex:Meta version="1"/></ex:Info>'
            )

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            expect(result.json!['$ns']).toEqual({ [EX_NS]: { prefix: 'ex', attributes: ['version'] } })
            expect(property(result.json!).ex.Info.Item).toEqual(['one', 'two'])

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:Item>')).toBe(2)
            expect(regenerated).toContain('<ex:Item>one</ex:Item>')
            expect(regenerated).toContain('<ex:Item>two</ex:Item>')
            expect(regenerated).toContain('<ex:Meta version="1"/>')
        })

        it('should keep repeated elements separate when one of them has an attribute', () => {
            const xml = inProperty('<ex:Info><ex:Item>one</ex:Item><ex:Item kind="x">two</ex:Item></ex:Info>')

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            const regenerated = result.regeneratedMpd!
            expect(regenerated).toContain('<ex:Item>one</ex:Item>')
            expect(regenerated).toContain('<ex:Item kind="x">two</ex:Item>')
        })

        it('should keep repeated elements separate directly under SupplementalProperty', () => {
            const xml = inProperty('<ex:Item>one</ex:Item><ex:Item>two</ex:Item>')

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            expect(property(result.json!).ex).toEqual({ Item: ['one', 'two'] })

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:Item>')).toBe(2)
            expect(regenerated).toContain('<ex:Item>one</ex:Item>')
            expect(regenerated).toContain('<ex:Item>two</ex:Item>')
        })

        it('should keep repeated elements separate directly under AdaptationSet', () => {
            const xml = mpdWith('<ex:Item>one</ex:Item><ex:Item>two</ex:Item>')

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            const adaptationSet = (result.json!['Period'] as any[])[0]['AdaptationSet'][0]
            expect(adaptationSet.ex).toEqual({ Item: ['one', 'two'] })

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:Item>')).toBe(2)
            expect(regenerated).toContain('<ex:Item>one</ex:Item>')
            expect(regenerated).toContain('<ex:Item>two</ex:Item>')
        })
    })

    describe('Default namespace redeclaration', () => {
        it('should keep repeated child elements of a default-namespace element separate', () => {
            const xml = inProperty('<pro xmlns="urn:example:pro"><Item>a</Item><Item>b</Item></pro>')

            const result = validator.validate(xml)
            expect(result.comparison?.differences).toBeUndefined()
            expect(result.success).toBe(true)

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<Item>')).toBe(2)
            expect(regenerated).toContain('<Item>a</Item>')
            expect(regenerated).toContain('<Item>b</Item>')
            expect(regenerated).not.toContain('a b')
        })
    })

    describe('Lower-case element names', () => {
        it('should keep repeated lower-case elements separate and not write them as an attribute', () => {
            const xml = inProperty('<ex:Info><ex:item>a</ex:item><ex:item>b</ex:item></ex:Info>')

            const result = validator.validate(xml)
            expect(result.comparison?.differences).toBeUndefined()
            expect(result.success).toBe(true)

            const regenerated = result.regeneratedMpd!
            expect(count(regenerated, '<ex:item>')).toBe(2)
            expect(regenerated).not.toContain('item="a b"')
        })
    })

    describe('JSON-authored documents', () => {
        function document(ns: unknown, ex: unknown): Record<string, unknown> {
            return {
                $ns: { [EX_NS]: ns },
                profiles: 'urn:mpeg:dash:profile:isoff-on-demand:2011',
                minBufferTime: 'PT2S',
                Period: [{
                    id: 'p0',
                    AdaptationSet: [{
                        id: 1,
                        mimeType: 'audio/mp4',
                        SupplementalProperty: [{ schemeIdUri: 'urn:example:p', ex }],
                        Representation: [{ id: 'r1', bandwidth: 64000 }],
                    }],
                }],
            }
        }

        it('should write an array of strings as repeated elements (simple $ns form)', () => {
            const xml = xmlConverter.convert(document('ex', { Item: ['a', 'b'] }))

            expect(count(xml, '<ex:Item>')).toBe(2)
            expect(xml).toContain('<ex:Item>a</ex:Item>')
            expect(xml).toContain('<ex:Item>b</ex:Item>')
            expect(xml).not.toContain('a b')

            // The regenerated XML converts back to the same extension content
            const back = mpdConverter.convert(xml)
            expect(back.success).toBe(true)
            expect(property(back.json!).ex).toEqual({ Item: ['a', 'b'] })
        })

        it('should write a nested array of strings as repeated elements', () => {
            const xml = xmlConverter.convert(document('ex', { Info: { Item: ['a', 'b', 'c'] } }))

            expect(count(xml, '<ex:Item>')).toBe(3)
            expect(xml).toContain('<ex:Item>a</ex:Item>')
            expect(xml).toContain('<ex:Item>b</ex:Item>')
            expect(xml).toContain('<ex:Item>c</ex:Item>')
        })

        it('should write an array mixing strings and objects as repeated elements', () => {
            const xml = xmlConverter.convert(document('ex', {
                Item: ['a', { Sub: 'b' }],
                Info: { Item: ['c', { Sub: 'd' }] },
            }))

            expect(count(xml, '<ex:Item>')).toBe(4)
            expect(xml).toContain('<ex:Item>a</ex:Item>')
            expect(xml).toContain('<ex:Sub>b</ex:Sub>')
            expect(xml).toContain('<ex:Item>c</ex:Item>')
            expect(xml).toContain('<ex:Sub>d</ex:Sub>')
        })

        it('should still write a primitive listed in $ns attributes as an attribute', () => {
            const xml = xmlConverter.convert(document(
                { prefix: 'ex', attributes: ['level'] },
                { level: 3, Info: { level: 4, Item: ['a', 'b'] } }
            ))

            expect(xml).toContain('<SupplementalProperty schemeIdUri="urn:example:p" ex:level="3">')
            expect(xml).toContain('<ex:Info level="4">')
            expect(xml).not.toContain('<ex:level>')
            expect(count(xml, '<ex:Item>')).toBe(2)
        })
    })

    describe('DASH list types (non-regression)', () => {
        it('should still write DASH list-typed attributes space-separated', () => {
            const xml = xmlConverter.convert({
                $ns: { [EX_NS]: 'ex' },
                profiles: 'urn:mpeg:dash:profile:isoff-on-demand:2011',
                minBufferTime: 'PT2S',
                Period: [{
                    id: 'p0',
                    AdaptationSet: [{
                        id: 1,
                        mimeType: 'audio/mp4',
                        audioSamplingRate: [44100, 48000],
                        SupplementalProperty: [{ schemeIdUri: 'urn:example:p', ex: { Item: ['a', 'b'] } }],
                        Representation: [
                            { id: 'r1', bandwidth: 64000 },
                            { id: 'r2', bandwidth: 96000, dependencyId: ['r1', 'r0'] },
                        ],
                    }],
                    Subset: [{ contains: [1, 2] }],
                }],
            })

            expect(xml).toContain('audioSamplingRate="44100 48000"')
            expect(xml).toContain('dependencyId="r1 r0"')
            expect(xml).toContain('<Subset contains="1 2"/>')
            expect(xml).not.toContain('<audioSamplingRate')
            expect(xml).not.toContain('<dependencyId')
            expect(xml).not.toContain('<contains')
            expect(count(xml, '<ex:Item>')).toBe(2)
        })

        it('should round-trip DASH list-typed attributes next to repeated extension elements', () => {
            const xml = `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" xmlns:ex="${EX_NS}" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011" minBufferTime="PT2S" type="static" mediaPresentationDuration="PT10S">
  <Period id="p0">
    <AdaptationSet id="1" mimeType="audio/mp4" audioSamplingRate="44100 48000">
      <SupplementalProperty schemeIdUri="urn:example:p"><ex:Item>one</ex:Item><ex:Item>two</ex:Item></SupplementalProperty>
      <Representation id="r1" bandwidth="64000"/>
      <Representation id="r2" bandwidth="96000" dependencyId="r1 r0"/>
    </AdaptationSet>
    <Subset contains="1 2"/>
  </Period>
</MPD>`

            const result = validator.validate(xml)
            expect(result.success).toBe(true)

            const period = (result.json!['Period'] as any[])[0]
            expect(period.AdaptationSet[0].audioSamplingRate).toEqual([44100, 48000])
            expect(period.AdaptationSet[0].Representation[1].dependencyId).toEqual(['r1', 'r0'])
            expect(period.Subset[0].contains).toEqual([1, 2])

            const regenerated = result.regeneratedMpd!
            expect(regenerated).toContain('audioSamplingRate="44100 48000"')
            expect(regenerated).toContain('dependencyId="r1 r0"')
            expect(regenerated).toContain('contains="1 2"')
            expect(count(regenerated, '<ex:Item>')).toBe(2)
        })
    })
})
