#!/usr/bin/env node
// Summarises a vitest JSON report for the Tool tests workflow.
//
//   node summarise.js <results.json> <permitted-skips.json> <summary.md>
//
// Counts passed, failed, skipped-and-permitted and skipped-and-not-permitted
// tests, writes a Markdown summary (also to GITHUB_STEP_SUMMARY when set) and
// exits non-zero if a test failed, a test file could not be run, a skipped
// test is not on the permitted list, or the report is missing or empty.
// A permitted entry that no longer matches a skipped test is reported so that
// the list does not go stale; it does not fail the job.
'use strict'

const fs = require('fs')

const [resultsPath, permittedPath, summaryPath] = process.argv.slice(2)
if (!resultsPath || !permittedPath) {
    console.error('usage: summarise.js <results.json> <permitted-skips.json> [summary.md]')
    process.exit(2)
}

const lines = []
const out = (line = '') => lines.push(line)
const finish = (code) => {
    const text = lines.join('\n') + '\n'
    process.stdout.write(text)
    if (summaryPath) fs.writeFileSync(summaryPath, text)
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text)
    process.exit(code)
}
const cell = (text) => String(text).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')

out('## Tool tests')
out()

let report
try {
    report = JSON.parse(fs.readFileSync(resultsPath, 'utf-8'))
} catch (error) {
    out(`**No test report.** \`${resultsPath}\` could not be read: ${cell(error.message)}`)
    out()
    out('The test run did not complete. See the log of the "Run tests" step.')
    finish(1)
}

const permitted = JSON.parse(fs.readFileSync(permittedPath, 'utf-8')).permitted
const normalise = (file) => file.replace(/\\/g, '/')
const permittedEntry = (file, title) =>
    permitted.find((entry) => normalise(file).endsWith(entry.file) && entry.name === title)

const passed = []
const failed = []
const skippedPermitted = []
const skippedOther = []
const brokenFiles = []
const usedEntries = new Set()

for (const file of report.testResults || []) {
    const assertions = file.assertionResults || []
    // A file that fails to load (syntax error, failing hook) has no failed assertion
    if (file.status === 'failed' && !assertions.some((a) => a.status === 'failed')) {
        brokenFiles.push({ file: file.name, message: file.message || 'file failed without a failed test' })
    }
    for (const assertion of assertions) {
        const test = { file: file.name, name: assertion.fullName || assertion.title, title: assertion.title }
        if (assertion.status === 'passed') {
            passed.push(test)
        } else if (assertion.status === 'failed') {
            failed.push({ ...test, message: (assertion.failureMessages || []).join('\n').split('\n')[0] })
        } else {
            // skipped, pending, todo, disabled: none of them ran
            const entry = permittedEntry(file.name, assertion.title)
            if (entry) {
                usedEntries.add(entry)
                skippedPermitted.push({ ...test, reason: entry.reason })
            } else {
                skippedOther.push({ ...test, status: assertion.status })
            }
        }
    }
}

const total = passed.length + failed.length + skippedPermitted.length + skippedOther.length
const short = (file) => normalise(file).replace(/^.*\/tools\//, '')

out('| Result | Tests |')
out('|---|---|')
out(`| Passed | ${passed.length} |`)
out(`| Failed | ${failed.length} |`)
out(`| Skipped, permitted | ${skippedPermitted.length} |`)
out(`| Skipped, not permitted | ${skippedOther.length} |`)
out(`| Test files that could not be run | ${brokenFiles.length} |`)
out(`| Total | ${total} in ${(report.testResults || []).length} files |`)
out()

if (failed.length) {
    out('### Failed')
    out()
    out('| File | Test | First line of the failure |')
    out('|---|---|---|')
    for (const t of failed) out(`| \`${short(t.file)}\` | ${cell(t.name)} | ${cell(t.message)} |`)
    out()
}
if (brokenFiles.length) {
    out('### Test files that could not be run')
    out()
    for (const f of brokenFiles) out(`- \`${short(f.file)}\`: ${cell(f.message.split('\n')[0])}`)
    out()
}
if (skippedOther.length) {
    out('### Skipped, not permitted')
    out()
    out('These tests did not run and are not listed in `.github/tool-tests/permitted-skips.json`.')
    out()
    out('| File | Test | Status |')
    out('|---|---|---|')
    for (const t of skippedOther) out(`| \`${short(t.file)}\` | ${cell(t.name)} | ${t.status} |`)
    out()
}
if (skippedPermitted.length) {
    out('### Skipped, permitted')
    out()
    out('| File | Test | Reason |')
    out('|---|---|---|')
    for (const t of skippedPermitted) out(`| \`${short(t.file)}\` | ${cell(t.name)} | ${cell(t.reason)} |`)
    out()
}
const stale = permitted.filter((entry) => !usedEntries.has(entry))
if (stale.length) {
    out('### Permitted skips that did not occur')
    out()
    out('These entries can be removed from the permitted list, or the test was renamed.')
    out()
    for (const entry of stale) out(`- \`${entry.file}\`: ${cell(entry.name)}`)
    out()
}

const ok = total > 0 && failed.length === 0 && skippedOther.length === 0 && brokenFiles.length === 0
out(ok ? '**Result: pass.**' : '**Result: fail.**')
if (total === 0) out('No tests were found in the report.')
finish(ok ? 0 : 1)
