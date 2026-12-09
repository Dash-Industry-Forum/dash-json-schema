/**
 * XML Normalizer for DASH MPD
 * 
 * Normalizes XML documents to enable semantic comparison between two XML files.
 * This handles differences in:
 * - Whitespace and indentation
 * - Attribute ordering
 * - Empty elements (self-closing vs explicit close tags)
 * - Numeric precision for equivalent values
 */

import * as fs from 'fs'
import * as path from 'path'
import { XMLParser, XMLBuilder } from 'fast-xml-parser'

export interface XmlNormalizerConfig {
    /** Sort attributes alphabetically */
    sortAttributes?: boolean
    /** Normalize whitespace in text content */
    normalizeWhitespace?: boolean
    /** Normalize numeric values (remove trailing zeros, etc.) */
    normalizeNumbers?: boolean
    /** Remove XML comments */
    removeComments?: boolean
    /** Remove xsi: namespace attributes (schemaLocation, etc.) */
    removeXsiAttributes?: boolean
    /** Normalize boolean values (0/1 to false/true) */
    normalizeBooleans?: boolean
    /** Remove xmlns declarations (they're semantically equivalent regardless of location) */
    removeXmlnsDeclarations?: boolean
    /**
     * JSON Schema used to decide which attribute and text values are integers,
     * numbers, booleans or lists. Values without type information are compared
     * as strings. If the schema cannot be loaded, a name-based list is used.
     */
    jsonSchemaPath?: string
}

/** Subset of JSON Schema needed to look up value types */
interface SchemaNode {
    type?: unknown
    $ref?: string
    items?: SchemaNode
    properties?: Record<string, SchemaNode>
    allOf?: SchemaNode[]
}

type ValueKind = 'integer' | 'number' | 'boolean' | 'integer-list' | 'number-list' | undefined

const DEFAULT_CONFIG: XmlNormalizerConfig = {
    sortAttributes: true,
    normalizeWhitespace: true,
    normalizeNumbers: true,
    removeComments: true,
    removeXsiAttributes: true,
    normalizeBooleans: true,
    removeXmlnsDeclarations: true,
    jsonSchemaPath: path.join(__dirname, '..', '..', 'schemas', 'json', 'dash-mpd.schema.json'),
}

/**
 * XML Normalizer class
 * 
 * Normalizes XML documents to a canonical form for comparison.
 */
export class XmlNormalizer {
    private config: XmlNormalizerConfig
    private schemaDefs: Record<string, SchemaNode> | null = null
    private documentSchema: SchemaNode | undefined
    private resolvedSchemas = new WeakMap<SchemaNode, SchemaNode>()

    constructor(config: Partial<XmlNormalizerConfig> = {}) {
        this.config = { ...DEFAULT_CONFIG, ...config }
        this.loadSchema()
    }

    /**
     * Load the JSON Schema that provides the value types (if available)
     */
    private loadSchema(): void {
        try {
            const schemaPath = this.config.jsonSchemaPath
            if (!schemaPath || !fs.existsSync(schemaPath)) {
                this.warnNoTypes(schemaPath)
                return
            }
            const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'))
            if (schema && typeof schema.$ref === 'string' && schema.$defs) {
                this.schemaDefs = schema.$defs
                this.documentSchema = { properties: { MPD: { $ref: schema.$ref } } }
            }
        } catch {
            this.schemaDefs = null
            this.documentSchema = undefined
            this.warnNoTypes(this.config.jsonSchemaPath)
        }
    }

    /**
     * Without the JSON Schema the comparison falls back to lists of attribute
     * names and is less exact. Say so once per normalizer.
     */
    private warnNoTypes(schemaPath: string | undefined): void {
        console.warn(
            `Round-trip comparison: JSON Schema ${schemaPath ? `"${schemaPath}" ` : ''}not available; ` +
            'values are compared by attribute name, not by schema type.'
        )
    }

    /**
     * Normalize an XML string to canonical form
     */
    normalize(xml: string): string {
        // Parse the XML
        const parser = new XMLParser({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            textNodeName: '#text',
            preserveOrder: false,
            commentPropName: this.config.removeComments ? undefined : '#comment',
            trimValues: true,
            parseAttributeValue: false,
            parseTagValue: false,
        })

        const parsed = parser.parse(xml)
        
        // Normalize the parsed structure
        const normalized = this.normalizeNode(parsed, this.documentSchema)
        
        // Build the normalized XML with sorted attributes
        const builder = new XMLBuilder({
            ignoreAttributes: false,
            attributeNamePrefix: '@_',
            textNodeName: '#text',
            format: true,
            indentBy: '  ',
            suppressEmptyNode: false,
            suppressBooleanAttributes: false,
        })

        let result = builder.build(normalized) as string
        
        // Ensure consistent line endings
        result = result.replace(/\r\n/g, '\n').trim()
        
        // Add XML declaration if not present
        if (!result.startsWith('<?xml')) {
            result = '<?xml version="1.0" encoding="UTF-8"?>\n' + result
        }
        
        return result
    }

    /**
     * Compare two XML strings for semantic equality
     * Returns true if they are semantically equivalent
     */
    compare(xml1: string, xml2: string): ComparisonResult {
        // Compare the lexical forms first (no number/boolean normalization)
        const typed = this.config.normalizeNumbers || this.config.normalizeBooleans
        const lexical = typed
            ? new XmlNormalizer({ ...this.config, normalizeNumbers: false, normalizeBooleans: false, jsonSchemaPath: undefined })
            : this
        const lex1 = lexical.normalize(xml1)
        const lex2 = lexical.normalize(xml2)

        if (lex1 === lex2) {
            return { equal: true }
        }

        const norm1 = typed ? this.normalize(xml1) : lex1
        const norm2 = typed ? this.normalize(xml2) : lex2

        if (norm1 === norm2) {
            // Same values, only the lexical form differs (e.g. "01280" vs "1280",
            // "5.0" vs "5", "1" vs "true"): equal, reported as information
            return { equal: true, lexicalDifferences: this.findDifferences(lex1, lex2) }
        }

        // Find differences for reporting
        const differences = this.findDifferences(norm1, norm2)
        
        return {
            equal: false,
            differences,
            normalizedXml1: norm1,
            normalizedXml2: norm2,
        }
    }

    /**
     * Recursively normalize a parsed XML node
     */
    private normalizeNode(node: unknown, schema?: SchemaNode): unknown {
        if (Array.isArray(node)) {
            return node.map(item => this.normalizeNode(item, schema))
        }

        if (typeof node !== 'object' || node === null) {
            return this.normalizeValue(node, schema)
        }

        const obj = node as Record<string, unknown>
        const result: Record<string, unknown> = {}

        // Separate attributes from elements
        const attributes: Array<[string, unknown]> = []
        const elements: Array<[string, unknown]> = []

        for (const [key, value] of Object.entries(obj)) {
            // Skip comments if configured
            if (this.config.removeComments && key === '#comment') {
                continue
            }

            // Skip xsi: attributes if configured
            if (this.config.removeXsiAttributes && (key.includes('xsi:') || key.includes('xmlns:xsi'))) {
                continue
            }

            // Skip xmlns declarations if configured (they're semantically equivalent)
            if (this.config.removeXmlnsDeclarations && (key.startsWith('@_xmlns') || key === 'xmlns')) {
                continue
            }

            if (key.startsWith('@_')) {
                // This is an attribute
                const normalizedValue = this.normalizeAttributeValue(key, value, schema)
                attributes.push([key, normalizedValue])
            } else if (key === '#text') {
                // Text content
                const normalized = this.normalizeTextContent(value)
                if (normalized !== '' && normalized !== undefined) {
                    result[key] = this.canonicalizeValue(normalized, this.valueKind(schema?.properties?.['$value']))
                }
            } else if (key === '?xml') {
                // XML declaration - skip or preserve
                // We'll add our own declaration
                continue
            } else {
                // Child element
                // Content in another namespace has no DASH type, whatever its local name
                const childSchema = this.isForeignElement(key, value) ? undefined : this.elementSchema(schema, key)
                elements.push([key, this.normalizeNode(value, childSchema)])
            }
        }

        // Sort attributes if configured
        if (this.config.sortAttributes) {
            attributes.sort((a, b) => this.attributeComparator(a[0], b[0]))
        }

        // Add attributes first (sorted)
        for (const [key, value] of attributes) {
            result[key] = value
        }

        // Add elements in their original order
        for (const [key, value] of elements) {
            result[key] = value
        }

        return result
    }

    /**
     * Comparator for sorting attributes
     * Puts xmlns declarations first, then other attributes alphabetically
     */
    private attributeComparator(a: string, b: string): number {
        const aIsXmlns = a.includes('xmlns')
        const bIsXmlns = b.includes('xmlns')
        
        if (aIsXmlns && !bIsXmlns) return -1
        if (!aIsXmlns && bIsXmlns) return 1
        
        return a.localeCompare(b)
    }

    /**
     * Normalize an attribute value
     */
    private normalizeAttributeValue(key: string, value: unknown, schema?: SchemaNode): unknown {
        if (typeof value !== 'string') {
            return value
        }

        let normalized = value

        // Normalize whitespace
        if (this.config.normalizeWhitespace) {
            normalized = normalized.trim()
        }

        // Type information available: normalize according to the schema type only
        if (this.schemaDefs) {
            return this.canonicalizeValue(normalized, this.valueKind(schema?.properties?.[key.slice(2)]))
        }

        // Normalize booleans (0/1 to false/true)
        if (this.config.normalizeBooleans && this.isBooleanAttribute(key)) {
            normalized = this.normalizeBooleanValue(normalized)
        }

        // Normalize numbers
        if (this.config.normalizeNumbers && this.isNumericAttribute(key)) {
            normalized = this.normalizeNumericValue(normalized)
        }

        return normalized
    }

    /**
     * Check if an attribute typically contains boolean values
     */
    private isBooleanAttribute(key: string): boolean {
        const booleanAttrs = new Set([
            '@_segmentAlignment', '@_subsegmentAlignment', '@_bitstreamSwitching',
            '@_audioPlaybackCapability', '@_videoPlaybackCapability',
        ])
        
        return booleanAttrs.has(key)
    }

    /**
     * Normalize a boolean value (0/1/true/false -> true/false)
     */
    private normalizeBooleanValue(value: string): string {
        if (value === '0' || value === 'false') {
            return 'false'
        }
        if (value === '1' || value === 'true') {
            return 'true'
        }
        return value
    }

    /**
     * Normalize text content
     */
    private normalizeTextContent(value: unknown): string | undefined {
        if (value === null || value === undefined) {
            return undefined
        }

        let text = String(value)

        if (this.config.normalizeWhitespace) {
            // Normalize internal whitespace (collapse multiple spaces to one)
            text = text.replace(/\s+/g, ' ').trim()
        }

        return text === '' ? undefined : text
    }

    /**
     * Normalize a generic value
     */
    private normalizeValue(value: unknown, schema?: SchemaNode): unknown {
        if (typeof value === 'string') {
            const text = this.config.normalizeWhitespace ? value.trim() : value
            return this.canonicalizeValue(text, this.valueKind(schema))
        }
        return value
    }

    /**
     * Resolve $ref and allOf of a schema node (one level)
     */
    private resolveSchema(node: SchemaNode | undefined, depth = 0): SchemaNode | undefined {
        if (!node || !this.schemaDefs || depth > 32) {
            return undefined
        }
        const cached = this.resolvedSchemas.get(node)
        if (cached) {
            return cached
        }

        let resolved: SchemaNode | undefined = node
        if (node.$ref) {
            const target = this.schemaDefs[node.$ref.replace('#/$defs/', '')]
            resolved = this.resolveSchema(target, depth + 1)
        } else if (node.allOf) {
            const properties: Record<string, SchemaNode> = {}
            let type = node.type
            for (const part of node.allOf) {
                const resolvedPart = this.resolveSchema(part, depth + 1)
                Object.assign(properties, resolvedPart?.properties)
                type = type ?? resolvedPart?.type
            }
            resolved = { type, items: node.items, properties: { ...properties, ...node.properties } }
        }

        if (resolved) {
            this.resolvedSchemas.set(node, resolved)
        }
        return resolved
    }

    /**
     * Get the schema of a child element (the item schema for repeated elements)
     */
    /**
     * True for an element with a namespace prefix or with a default-namespace
     * declaration other than the DASH MPD namespace.
     */
    private isForeignElement(name: string, value: unknown): boolean {
        if (name.includes(':')) return true
        const nodes = Array.isArray(value) ? value : [value]
        return nodes.some(node =>
            typeof node === 'object' && node !== null &&
            typeof (node as Record<string, unknown>)['@_xmlns'] === 'string' &&
            (node as Record<string, unknown>)['@_xmlns'] !== 'urn:mpeg:dash:schema:mpd:2011'
        )
    }

    private elementSchema(parent: SchemaNode | undefined, name: string): SchemaNode | undefined {
        const child = this.resolveSchema(parent?.properties?.[name])
        return child?.type === 'array' ? this.resolveSchema(child.items) : child
    }

    /**
     * Determine how a value with the given schema is compared
     */
    private valueKind(schema: SchemaNode | undefined): ValueKind {
        const resolved = this.resolveSchema(schema)
        const type = resolved?.type
        if (type === 'integer' || type === 'number' || type === 'boolean') {
            return type
        }
        if (type === 'array') {
            const itemType = this.resolveSchema(resolved?.items)?.type
            if (itemType === 'integer') return 'integer-list'
            if (itemType === 'number') return 'number-list'
        }
        return undefined
    }

    /**
     * Bring a typed value to its canonical lexical form. Values without type
     * information and values that are not valid for their type stay unchanged,
     * so they are compared as strings.
     */
    private canonicalizeValue(value: string, kind: ValueKind): string {
        if (kind === 'boolean') {
            return this.config.normalizeBooleans ? this.normalizeBooleanValue(value) : value
        }
        if (!kind || !this.config.normalizeNumbers) {
            return value
        }
        switch (kind) {
            case 'integer':
                return this.canonicalInteger(value)
            case 'number':
                return this.canonicalDouble(value)
            case 'integer-list':
                return value.split(/\s+/).map(item => this.canonicalInteger(item)).join(' ')
            case 'number-list':
                return value.split(/\s+/).map(item => this.canonicalDouble(item)).join(' ')
        }
    }

    /**
     * Canonical form of an integer: no leading "+", no leading zeros.
     * Uses BigInt, so no digit is lost for values beyond 2^53.
     */
    private canonicalInteger(value: string): string {
        return /^[+-]?\d+$/.test(value) ? BigInt(value).toString() : value
    }

    /**
     * Canonical form of an xs:double or xs:float value. The value space is the
     * set of IEEE 754 doubles, so two literals that denote the same double are
     * equal ("0.1" and "0.1000000000000000055"). A literal outside the finite
     * range keeps its exact decimal form. "INF", "-INF", "NaN" stay unchanged.
     */
    private canonicalDouble(value: string): string {
        const decimal = this.canonicalDecimal(value)
        if (decimal === value && !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) {
            return value
        }
        const double = Number(value)
        return Number.isFinite(double) ? String(double === 0 ? 0 : double) : decimal
    }

    /**
     * Canonical form of a decimal or floating-point value ("5.0" and "1.5E1"
     * become "5" and "15"). Works on the digits, not on a double, so the
     * result is exact. "INF", "-INF", "NaN" and other strings stay unchanged.
     */
    private canonicalDecimal(value: string): string {
        const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d{1,6}))?$/.exec(value)
        if (!match || (match[2] === '' && !match[3])) {
            return value
        }

        const fraction = match[3] || ''
        const allDigits = (match[2] + fraction).replace(/^0+/, '')
        if (allDigits === '') {
            return '0'
        }
        const digits = allDigits.replace(/0+$/, '')
        const exponent = (match[4] ? parseInt(match[4], 10) : 0) - fraction.length + (allDigits.length - digits.length)
        const sign = match[1] === '-' ? '-' : ''

        if (exponent >= 0) {
            return exponent <= 30 ? sign + digits + '0'.repeat(exponent) : `${sign}${digits}e${exponent}`
        }
        const point = digits.length + exponent
        if (point > 0) {
            return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`
        }
        return point >= -30 ? `${sign}0.${'0'.repeat(-point)}${digits}` : `${sign}${digits}e${exponent}`
    }

    /**
     * Check if an attribute typically contains numeric values
     */
    private isNumericAttribute(key: string): boolean {
        const numericAttrs = new Set([
            '@_bandwidth', '@_width', '@_height', '@_startNumber', '@_timescale',
            '@_presentationTimeOffset', '@_duration', '@_d', '@_t', '@_r', '@_n', '@_k',
            '@_availabilityTimeOffset', '@_minWidth', '@_maxWidth', '@_minHeight', '@_maxHeight',
            '@_minBandwidth', '@_maxBandwidth', '@_qualityRanking', '@_selectionPriority',
            '@_maximumSAPPeriod', '@_startWithSAP', '@_subsegmentStartsWithSAP',
        ])
        
        return numericAttrs.has(key)
    }

    /**
     * Normalize a numeric string value
     * Handles cases like "1.0" vs "1" or "1.500" vs "1.5"
     * without converting to a double (no loss of precision)
     */
    private normalizeNumericValue(value: string): string {
        return this.canonicalDecimal(value)
    }

    /**
     * Find differences between two normalized XML strings
     */
    private findDifferences(xml1: string, xml2: string): string[] {
        const lines1 = xml1.split('\n')
        const lines2 = xml2.split('\n')
        const differences: string[] = []

        const maxLines = Math.max(lines1.length, lines2.length)
        for (let i = 0; i < maxLines; i++) {
            const line1 = lines1[i] || '<missing>'
            const line2 = lines2[i] || '<missing>'
            
            if (line1 !== line2) {
                differences.push(`Line ${i + 1}:`)
                differences.push(`  - ${line1}`)
                differences.push(`  + ${line2}`)
            }
        }

        // Limit to first 20 differences
        if (differences.length > 60) {
            return [...differences.slice(0, 60), `... and ${Math.floor((differences.length - 60) / 3)} more differences`]
        }

        return differences
    }
}

export interface ComparisonResult {
    equal: boolean
    differences?: string[]
    /** Informational: values are equal, only their lexical form differs (equal stays true) */
    lexicalDifferences?: string[]
    normalizedXml1?: string
    normalizedXml2?: string
}

/**
 * Convenience function for comparing two XML strings
 */
export function compareXml(xml1: string, xml2: string, config?: Partial<XmlNormalizerConfig>): ComparisonResult {
    const normalizer = new XmlNormalizer(config)
    return normalizer.compare(xml1, xml2)
}

/**
 * Convenience function for normalizing an XML string
 */
export function normalizeXml(xml: string, config?: Partial<XmlNormalizerConfig>): string {
    const normalizer = new XmlNormalizer(config)
    return normalizer.normalize(xml)
}

export default XmlNormalizer
