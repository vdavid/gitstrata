import { describe, it, expect } from 'vitest'
import {
    detectLanguage,
    detectLanguageByContent,
    detectLanguageByPath,
    getLanguages,
    isHeaderPath,
    resolveHeaderLanguage,
    toUnrecognizedKey,
} from '#lib/languages.js'

const detect = (path: string) => detectLanguageByPath(path, resolveHeaderLanguage(false))?.id

describe('detectLanguageByPath', () => {
    it.each([
        ['src/main.tf', 'terraform'],
        ['lisp/simple.el', 'elisp'],
        ['runtime/ftplugin/c.vim', 'vimscript'],
        ['contracts/Token.sol', 'solidity'],
        ['tests/unit/basic.tcl', 'tcl'],
        ['locale/hu/LC_MESSAGES/django.po', 'translations'],
        ['src/lib.pyi', 'python'],
        ['boot.S', 'assembly'],
        ['data/results.csv', 'config'],
        ['app.csproj', 'config'],
    ])('recognizes the extension of %s', (path, id) => {
        expect(detect(path)).toBe(id)
    })

    it.each([
        ['Makefile', 'build'],
        ['src/Makefile.am', 'build'],
        ['Makefile.common', 'build'],
        ['Dockerfile', 'build'],
        ['docker/Dockerfile.dev', 'build'],
        ['CMakeLists.txt', 'build'],
        ['Gemfile', 'ruby'],
        ['Rakefile', 'ruby'],
        ['Jenkinsfile', 'groovy'],
        ['CODEOWNERS', 'config'],
        ['requirements.txt', 'config'],
        ['LICENSE', 'docs'],
        ['LICENSE-MIT', 'docs'],
        ['lisp/ChangeLog.12', 'docs'],
        ['.gitignore', 'config'],
        ['.env.production', 'config'],
        ['.bashrc', 'shell'],
    ])('recognizes the filename of %s', (path, id) => {
        expect(detect(path)).toBe(id)
    })

    it('looks through template suffixes such as .in and .example', () => {
        expect(detect('doc/build.html.in')).toBe('html')
        expect(detect('settings.json.example')).toBe('config')
        expect(detect('Makefile.in')).toBe('build')
        expect(detect('.env.example')).toBe('config')
    })

    it('leaves the rest unrecognized', () => {
        expect(detect('data.xyz')).toBeUndefined()
        expect(detect('bin/run')).toBeUndefined()
        expect(detect('constructor')).toBeUndefined()
        expect(detect('.in')).toBe('config')
        expect(detect('licensed-code')).toBeUndefined()
    })

    it('registers each extension, filename, and interpreter once', () => {
        for (const field of ['extensions', 'filenames', 'interpreters'] as const) {
            const all = getLanguages().flatMap((lang) => [...new Set((lang[field] ?? []).map((v) => v))])
            const lower = field === 'extensions' ? all.filter((v) => v === v.toLowerCase()) : all
            expect(lower.filter((value, i) => lower.indexOf(value) !== i)).toEqual([])
        }
    })
})

describe('isHeaderPath', () => {
    it('covers every path whose language depends on C++ sources in the tree', () => {
        expect(isHeaderPath('src/a.h')).toBe(true)
        expect(isHeaderPath('src/config.h.in')).toBe(true)
        expect(isHeaderPath('src/a.hpp')).toBe(false)
        expect(isHeaderPath('src/a.c')).toBe(false)
    })
})

describe('detectLanguage', () => {
    const detectWith = (path: string, content: string) => {
        const byPath = detectLanguageByPath(path, resolveHeaderLanguage(false))
        return detectLanguage(path, byPath, content)?.id
    }

    it.each([
        ['<?xml version="1.0" encoding="utf-8"?>\n<!DOCTYPE TS>\n<TS version="2.1">', 'translations'],
        ['\n<!DOCTYPE TS><TS>', 'translations'],
        ['<TS version="2.0" language="hu">', 'translations'],
        ['export const a = 1', 'typescript'],
        ['const xml = `<?xml version="1.0"?><TS>`', 'typescript'],
        ['<T>(x: T) => x', 'typescript'],
        ['', 'typescript'],
    ])('tells Qt translations from TypeScript in .ts: %j', (content, id) => {
        expect(detectWith('src/locale/app_hu.ts', content)).toBe(id)
    })

    it('leaves .tsx alone', () => {
        expect(detectWith('src/App.tsx', '<TS version="2.0">')).toBe('typescript')
    })

    it.each([
        ['#!/usr/bin/perl -w\nprint 1', 'perl'],
        ['use strict;\nuse Test::More;\n', 'perl'],
        ['BEGIN {\n    chdir "t";\n}', 'perl'],
        ['print "1..4\\n";\n', 'perl'],
        ['use Test::More;\nis run(), <<EOT;\n  $ ack foo\nEOT\n', 'perl'],
        ['Build it:\n\n  $ dune build\n  Error: nope\n  [1]\n', 'cram'],
        ['  $ cat > a.pl <<EOF\n  > use strict;\n  > EOF\n', 'cram'],
        ['use v6;\nuse Test;\n', undefined],
        ['terra add(a : int)\nend\n', undefined],
        ['#!/bin/sh\necho 1..1\n', 'shell'],
    ])('only counts Perl as Perl in .t: %j', (content, id) => {
        expect(detectWith('t/basic.t', content)).toBe(id)
    })
})

describe('detectLanguageByContent', () => {
    it.each([
        ['#!/bin/sh\necho hi', 'shell'],
        ['#! /bin/sh\r\necho hi', 'shell'],
        ['#!/usr/bin/env bash', 'shell'],
        ['#!/usr/bin/env -S deno run --allow-net', 'typescript'],
        ['#!/usr/bin/env FOO=1 node', 'javascript'],
        ['#!/usr/bin/python3.12\n', 'python'],
        ['#!/usr/bin/perl -w', 'perl'],
    ])('reads the shebang %j', (content, id) => {
        expect(detectLanguageByContent(content)?.id).toBe(id)
    })

    it('ignores other content', () => {
        expect(detectLanguageByContent('hello\n#!/bin/sh')).toBeUndefined()
        expect(detectLanguageByContent('#!/usr/bin/env')).toBeUndefined()
        expect(detectLanguageByContent('#!/opt/unknown')).toBeUndefined()
        expect(detectLanguageByContent('')).toBeUndefined()
    })
})

describe('toUnrecognizedKey', () => {
    it('uses the lowercase extension, or the filename when there is none', () => {
        expect(toUnrecognizedKey('a/b/data.XYZ')).toBe('.xyz')
        expect(toUnrecognizedKey('bin/run')).toBe('run')
    })
})
