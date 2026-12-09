/**
 * Tests for the value comparison of the round-trip validator (issue #28)
 *
 * The comparison must not lose precision: integers beyond 2^53 are compared
 * digit by digit, and equal values in a different lexical form stay equal.
 */

import { describe, it, expect } from 'vitest'
import { RoundTripValidator } from '../round-trip-validator'
import { XmlNormalizer } from '../xml-normalizer'

const validator = new RoundTripValidator({
    skipXsdValidation: true,
    skipJsonSchemaValidation: true,
})

function mpd(adaptationSetAttributes: string, content: string, representationAttributes = ''): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" profiles="urn:mpeg:dash:profile:isoff-live:2011" type="static" mediaPresentationDuration="PT10S" minBufferTime="PT2S">
  <Period id="p0">
    <AdaptationSet id="1" mimeType="video/mp4" ${adaptationSetAttributes}>
      ${content}
      <Representation id="v1" bandwidth="5000000" ${representationAttributes}/>
    </AdaptationSet>
  </Period>
</MPD>`
}

function segmentTemplate(time: string): string {
    return `<SegmentTemplate timescale="90000" presentationTimeOffset="${time}" media="v-$Time$.m4s" initialization="v-init.mp4"><SegmentTimeline><S t="${time}" d="180000" r="4"/></SegmentTimeline></SegmentTemplate>`
}

function timeline(sAttributes: string): string {
    return mpd('', `<SegmentTemplate timescale="90000" media="v-$Time$.m4s"><SegmentTimeline><S ${sAttributes}/></SegmentTimeline></SegmentTemplate>`)
}

describe('Round-trip comparison without loss of precision', () => {
    describe('Lossy round trips are reported', () => {
        it('should report a difference for 2^53+1', () => {
            const result = validator.validate(mpd('', segmentTemplate('9007199254740993')))

            expect(result.regeneratedMpd).toBeDefined()
            expect(result.comparison).toBeDefined()
            expect(result.comparison!.equal).toBe(false)
            expect(result.success).toBe(false)
            expect(result.comparison!.differences!.join('\n')).toContain('9007199254740993')
        })

        it('should report a difference for 2^64-1', () => {
            const result = validator.validate(mpd('', segmentTemplate('18446744073709551615')))

            expect(result.regeneratedMpd).toBeDefined()
            expect(result.comparison).toBeDefined()
            expect(result.comparison!.equal).toBe(false)
            expect(result.success).toBe(false)
            expect(result.comparison!.differences!.join('\n')).toContain('18446744073709551615')
        })

        it('should still round-trip integers up to 2^53', () => {
            const result = validator.validate(mpd('', segmentTemplate('9007199254740992')))

            expect(result.success).toBe(true)
            expect(result.comparison!.lexicalDifferences).toBeUndefined()
        })
    })

    describe('Different values', () => {
        it('should distinguish 2^53+1 from 2^53', () => {
            const result = validator.compareMpd(timeline('t="9007199254740993" d="10"'), timeline('t="9007199254740992" d="10"'))
            expect(result.equal).toBe(false)
            expect(result.differences!.length).toBeGreaterThan(0)
        })

        it('should distinguish 2^64-1 from its double approximation', () => {
            const result = validator.compareMpd(
                mpd('', '').replace('AdaptationSet id="1"', 'AdaptationSet id="18446744073709551615"'),
                mpd('', '').replace('AdaptationSet id="1"', 'AdaptationSet id="18446744073709552000"'))
            expect(result.equal).toBe(false)
        })

        it('should distinguish 2^64-1 from its double approximation in a string attribute', () => {
            const result = validator.compareMpd(
                mpd('', '').replace('id="v1"', 'id="18446744073709551615"'),
                mpd('', '').replace('id="v1"', 'id="18446744073709552000"'))
            expect(result.equal).toBe(false)
        })

        it('should distinguish small integers', () => {
            const result = validator.compareMpd(timeline('t="0" d="10"'), timeline('t="0" d="11"'))
            expect(result.equal).toBe(false)
        })

        it('should distinguish numbers with different values', () => {
            const result = validator.compareMpd(mpd('', '<BaseURL availabilityTimeOffset="5.0">a/</BaseURL>'), mpd('', '<BaseURL availabilityTimeOffset="5.01">a/</BaseURL>'))
            expect(result.equal).toBe(false)
        })

        it('should compare INF and numbers as strings', () => {
            const result = validator.compareMpd(mpd('', '<BaseURL availabilityTimeOffset="INF">a/</BaseURL>'), mpd('', '<BaseURL availabilityTimeOffset="5">a/</BaseURL>'))
            expect(result.equal).toBe(false)
        })

        it('should not normalize string attributes that look numeric', () => {
            // Representation@id is xs:string: "01" and "1" are different identifiers
            const result = validator.compareMpd(mpd('', '').replace('id="v1"', 'id="01"'), mpd('', '').replace('id="v1"', 'id="1"'))
            expect(result.equal).toBe(false)
        })

        it('should not treat 1 and true as equal in a non-boolean attribute', () => {
            // startWithSAP is an integer (SAPType), Representation@id is a string
            expect(validator.compareMpd(mpd('startWithSAP="1"', ''), mpd('startWithSAP="true"', '')).equal).toBe(false)
            expect(validator.compareMpd(mpd('', '').replace('id="v1"', 'id="1"'), mpd('', '').replace('id="v1"', 'id="true"')).equal).toBe(false)
        })

        it('should distinguish true from false', () => {
            const result = validator.compareMpd(mpd('bitstreamSwitching="1"', ''), mpd('bitstreamSwitching="false"', ''))
            expect(result.equal).toBe(false)
        })
    })

    describe('Equal values', () => {
        it('should ignore leading zeros of integers', () => {
            const result = validator.compareMpd(mpd('', '', 'width="01280"'), mpd('', '', 'width="1280"'))
            expect(result.equal).toBe(true)
            expect(result.lexicalDifferences!.join('\n')).toContain('01280')
        })

        it('should ignore a leading plus sign of integers', () => {
            const result = validator.compareMpd(timeline('t="0" d="10" r="+4"'), timeline('t="0" d="10" r="4"'))
            expect(result.equal).toBe(true)
        })

        it('should treat 5.0 and 5 as equal numbers', () => {
            const result = validator.compareMpd(mpd('', '<BaseURL availabilityTimeOffset="5.0">a/</BaseURL>'), mpd('', '<BaseURL availabilityTimeOffset="5">a/</BaseURL>'))
            expect(result.equal).toBe(true)
            expect(result.lexicalDifferences).toBeDefined()
        })

        it('should treat 1.5E1 and 15 as equal numbers', () => {
            const result = validator.compareMpd(mpd('', '<BaseURL availabilityTimeOffset="1.5E1">a/</BaseURL>'), mpd('', '<BaseURL availabilityTimeOffset="15">a/</BaseURL>'))
            expect(result.equal).toBe(true)
        })

        it('should treat identical big integers as equal', () => {
            const xml = timeline('t="18446744073709551615" d="9007199254740993"')
            const result = validator.compareMpd(xml, xml)
            expect(result.equal).toBe(true)
            expect(result.lexicalDifferences).toBeUndefined()
        })

        it('should treat big integers with leading zeros as equal', () => {
            const result = validator.compareMpd(timeline('t="009007199254740993" d="10"'), timeline('t="9007199254740993" d="10"'))
            expect(result.equal).toBe(true)
        })

        it('should treat INF as equal to INF', () => {
            const xml = mpd('', '<BaseURL availabilityTimeOffset="INF">a/</BaseURL>')
            expect(validator.compareMpd(xml, xml).equal).toBe(true)
        })

        it('should treat 1/0 and true/false as equal in boolean attributes', () => {
            // bitstreamSwitching and codingDependency are xs:boolean in the MPD XSD
            const result = validator.compareMpd(
                mpd('bitstreamSwitching="1" segmentAlignment="0"', '', 'codingDependency="1"'),
                mpd('bitstreamSwitching="true" segmentAlignment="false"', '', 'codingDependency="true"'))
            expect(result.equal).toBe(true)
            expect(result.lexicalDifferences).toBeDefined()
        })

        it('should round-trip boolean 1/0 with success and a lexical note', () => {
            const result = validator.validate(mpd('bitstreamSwitching="1" segmentAlignment="0"', segmentTemplate('0'), 'codingDependency="1"'))

            expect(result.success).toBe(true)
            expect(result.comparison!.equal).toBe(true)
            expect(result.comparison!.lexicalDifferences).toBeDefined()
        })

        it('should ignore whitespace and item form in integer lists', () => {
            const result = validator.compareMpd(mpd('', '', 'audioSamplingRate="048000  44100"'), mpd('', '', 'audioSamplingRate="48000 44100"'))
            expect(result.equal).toBe(true)
        })
    })

    describe('Review findings', () => {
        const normalizer = new XmlNormalizer()
        const wrap = (content: string) => mpd('', content)

        it('should treat two literals of the same double as equal', () => {
            const a = wrap('<SegmentTemplate availabilityTimeOffset="0.1000000000000000055" media="v-$Number$.m4s" duration="2"/>')
            const b = wrap('<SegmentTemplate availabilityTimeOffset="0.1" media="v-$Number$.m4s" duration="2"/>')
            expect(normalizer.compare(a, b).equal).toBe(true)
        })

        it('should treat different doubles as different', () => {
            const a = wrap('<SegmentTemplate availabilityTimeOffset="0.1" media="v-$Number$.m4s" duration="2"/>')
            const b = wrap('<SegmentTemplate availabilityTimeOffset="0.10000000000000002" media="v-$Number$.m4s" duration="2"/>')
            expect(normalizer.compare(a, b).equal).toBe(false)
        })

        it('should not apply DASH types to an element that redeclares the default namespace', () => {
            const a = wrap('<SupplementalProperty schemeIdUri="urn:example:p"><SegmentTimeline xmlns="urn:example:e"><S t="01"/></SegmentTimeline></SupplementalProperty>')
            const b = wrap('<SupplementalProperty schemeIdUri="urn:example:p"><SegmentTimeline xmlns="urn:example:e"><S t="1"/></SegmentTimeline></SupplementalProperty>')
            expect(normalizer.compare(a, b).equal).toBe(false)
        })
    })

    describe('Without type information', () => {
        const untyped = new XmlNormalizer({ jsonSchemaPath: undefined })

        it('should compare big integers exactly', () => {
            expect(untyped.compare(timeline('t="9007199254740993" d="10"'), timeline('t="9007199254740992" d="10"')).equal).toBe(false)
            expect(untyped.compare(timeline('t="0" d="10"'), timeline('t="0" d="11"')).equal).toBe(false)
        })

        it('should keep equal values in a different lexical form equal', () => {
            expect(untyped.compare(mpd('', '', 'width="01280"'), mpd('', '', 'width="1280"')).equal).toBe(true)
            expect(untyped.compare(mpd('', '<BaseURL availabilityTimeOffset="1.5E1">a/</BaseURL>'), mpd('', '<BaseURL availabilityTimeOffset="15">a/</BaseURL>')).equal).toBe(true)
            expect(untyped.compare(mpd('bitstreamSwitching="1"', ''), mpd('bitstreamSwitching="true"', '')).equal).toBe(true)
        })
    })
})
