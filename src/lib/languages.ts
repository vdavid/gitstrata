import type { LanguageDefinition } from './types'

/** Directory names that indicate test code (global defaults) */
export const defaultTestDirPatterns = [
    'test',
    'tests',
    '__tests__',
    '__mocks__',
    '__fixtures__',
    'spec',
    'e2e',
    'testutil',
    'testdata',
]

/**
 * Count lines inside Rust #[cfg(test)] blocks using brace-depth tracking.
 * Ported from the Go reference implementation.
 */
export const countRustInlineTestLines = (content: string): number => {
    let testLines = 0
    let depth = 0
    let inTestBlock = false

    for (const line of content.split('\n')) {
        const trimmed = line.trim()

        if (!inTestBlock && trimmed.includes('#[cfg(test)]')) {
            inTestBlock = true
            testLines++
            depth += countChar(line, '{') - countChar(line, '}')
            continue
        }

        if (inTestBlock) {
            testLines++
            depth += countChar(line, '{') - countChar(line, '}')
            if (depth <= 0) {
                inTestBlock = false
                depth = 0
            }
        }
    }

    return testLines
}

/**
 * Count lines inside Zig `test "..." { ... }` blocks using brace-depth tracking.
 * Similar approach to countRustInlineTestLines.
 */
export const countZigInlineTestLines = (content: string): number => {
    let testLines = 0
    let depth = 0
    let inTestBlock = false

    for (const line of content.split('\n')) {
        const trimmed = line.trim()

        if (!inTestBlock && (trimmed.startsWith('test "') || trimmed.startsWith('test {'))) {
            inTestBlock = true
            testLines++
            depth += countChar(line, '{') - countChar(line, '}')
            continue
        }

        if (inTestBlock) {
            testLines++
            depth += countChar(line, '{') - countChar(line, '}')
            if (depth <= 0) {
                inTestBlock = false
                depth = 0
            }
        }
    }

    return testLines
}

const countChar = (str: string, char: string): number => {
    let count = 0
    for (let i = 0; i < str.length; i++) {
        if (str[i] === char) count++
    }
    return count
}

/** All recognized languages, ordered by priority for extension conflicts */
const languages: readonly LanguageDefinition[] = [
    {
        id: 'python',
        name: 'Python',
        extensions: ['.py', '.pyw', '.pyi', '.pyx', '.pxd', '.sage'],
        filenames: ['SConstruct', 'SConscript'],
        interpreters: ['python', 'pypy', 'uv'],
        testFilePatterns: ['test_*.py', '*_test.py', 'conftest.py'],
    },
    {
        id: 'javascript',
        name: 'JavaScript',
        extensions: ['.js', '.jsx', '.mjs', '.cjs'],
        interpreters: ['node', 'nodejs', 'bun'],
        testFilePatterns: [
            '*.test.js',
            '*.spec.js',
            '*.test.jsx',
            '*.spec.jsx',
            '*.test.mjs',
            '*.spec.mjs',
            '*.test.cjs',
            '*.spec.cjs',
        ],
    },
    {
        id: 'typescript',
        name: 'TypeScript',
        extensions: ['.ts', '.tsx', '.mts', '.cts'],
        interpreters: ['deno', 'tsx', 'ts-node'],
        testFilePatterns: [
            '*.test.ts',
            '*.spec.ts',
            '*.test.tsx',
            '*.spec.tsx',
            '*.test.mts',
            '*.spec.mts',
            '*.test.cts',
            '*.spec.cts',
        ],
    },
    {
        id: 'rust',
        name: 'Rust',
        extensions: ['.rs'],
        countInlineTestLines: countRustInlineTestLines,
    },
    {
        id: 'go',
        name: 'Go',
        extensions: ['.go'],
        testFilePatterns: ['*_test.go'],
    },
    {
        id: 'c',
        name: 'C',
        extensions: ['.c'],
        testFilePatterns: ['test_*.c', '*_test.c'],
    },
    {
        id: 'cpp',
        name: 'C++',
        extensions: ['.cpp', '.cc', '.cxx', '.hpp', '.hxx', '.hh', '.cppm', '.ixx', '.inl', '.ipp', '.tpp'],
        testFilePatterns: ['test_*.cpp', '*_test.cpp', '*_test.cc', '*_test.cxx'],
    },
    {
        id: 'csharp',
        name: 'C#',
        extensions: ['.cs', '.csx'],
        testFilePatterns: ['*Tests.cs', '*Test.cs'],
    },
    {
        id: 'java',
        name: 'Java',
        extensions: ['.java'],
        testFilePatterns: ['*Test.java', '*Tests.java', '*IT.java'],
    },
    {
        id: 'kotlin',
        name: 'Kotlin',
        extensions: ['.kt', '.kts'],
        interpreters: ['kotlin'],
        testFilePatterns: ['*Test.kt', '*Tests.kt'],
    },
    {
        id: 'swift',
        name: 'Swift',
        extensions: ['.swift'],
        interpreters: ['swift'],
        testFilePatterns: ['*Tests.swift', '*Test.swift'],
    },
    {
        id: 'objc',
        name: 'Objective-C',
        extensions: ['.m', '.mm'],
        testFilePatterns: ['*Tests.m', '*Test.m'],
    },
    {
        id: 'zig',
        name: 'Zig',
        extensions: ['.zig', '.zon'],
        countInlineTestLines: countZigInlineTestLines,
    },
    {
        id: 'ruby',
        name: 'Ruby',
        extensions: ['.rb', '.rake', '.gemspec', '.podspec', '.ru', '.rbi'],
        filenames: [
            'Rakefile',
            'Gemfile',
            'Podfile',
            'Fastfile',
            'Appfile',
            'Brewfile',
            'Guardfile',
            'Vagrantfile',
            'Dangerfile',
        ],
        interpreters: ['ruby'],
        testFilePatterns: ['*_test.rb', '*_spec.rb'],
    },
    {
        id: 'php',
        name: 'PHP',
        extensions: ['.php', '.phtml', '.phpt'],
        interpreters: ['php'],
        testFilePatterns: ['*Test.php', '*.phpt'],
    },
    {
        id: 'scala',
        name: 'Scala',
        extensions: ['.scala', '.sbt', '.sc'],
        interpreters: ['scala'],
        testFilePatterns: ['*Test.scala', '*Spec.scala'],
    },
    {
        id: 'dart',
        name: 'Dart',
        extensions: ['.dart'],
        interpreters: ['dart'],
        testFilePatterns: ['*_test.dart'],
    },
    {
        id: 'elixir',
        name: 'Elixir',
        extensions: ['.ex', '.exs'],
        interpreters: ['elixir'],
        testFilePatterns: ['*_test.exs'],
    },
    {
        id: 'haskell',
        name: 'Haskell',
        extensions: ['.hs', '.lhs', '.hsc'],
        interpreters: ['runghc', 'runhaskell', 'stack'],
        testFilePatterns: ['*Spec.hs'],
    },
    {
        id: 'lua',
        name: 'Lua',
        extensions: ['.lua', '.luau'],
        interpreters: ['lua', 'luajit'],
        testFilePatterns: ['*_test.lua', '*_spec.lua'],
    },
    {
        id: 'perl',
        name: 'Perl',
        extensions: ['.pl', '.pm', '.t'],
        interpreters: ['perl'],
        testFilePatterns: ['*.t'],
        testDirPatterns: ['test', 'tests', '__tests__', 'spec', 'e2e', 'testutil', 'testdata', 't'],
    },
    {
        id: 'r',
        name: 'R',
        extensions: ['.r', '.R'],
        filenames: ['.Rprofile'],
        interpreters: ['Rscript'],
        testFilePatterns: ['test-*.R', 'test_*.R'],
    },
    {
        id: 'julia',
        name: 'Julia',
        extensions: ['.jl'],
        interpreters: ['julia'],
    },
    {
        id: 'clojure',
        name: 'Clojure',
        extensions: ['.clj', '.cljs', '.cljc', '.bb'],
        interpreters: ['bb'],
        testFilePatterns: ['*_test.clj', '*_test.cljs', '*_test.cljc'],
    },
    {
        id: 'erlang',
        name: 'Erlang',
        extensions: ['.erl', '.hrl', '.escript', '.yrl', '.xrl'],
        interpreters: ['escript'],
        testFilePatterns: ['*_SUITE.erl', '*_test.erl', '*_tests.erl'],
    },
    {
        id: 'ocaml',
        name: 'OCaml',
        extensions: ['.ml', '.mli', '.mll', '.mly'],
        interpreters: ['ocaml'],
        testFilePatterns: ['*_test.ml'],
    },
    {
        id: 'fsharp',
        name: 'F#',
        extensions: ['.fs', '.fsx', '.fsi'],
        testFilePatterns: ['*Tests.fs', '*Test.fs'],
    },
    {
        id: 'shell',
        name: 'Shell',
        extensions: ['.sh', '.bash', '.zsh', '.fish', '.ksh', '.bats', '.command'],
        filenames: [
            '.bashrc',
            '.bash_profile',
            '.bash_aliases',
            '.profile',
            '.zshrc',
            '.zshenv',
            '.zprofile',
            '.envrc',
        ],
        interpreters: ['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish', 'bats'],
        noTestSplit: true,
    },
    {
        id: 'powershell',
        name: 'PowerShell',
        extensions: ['.ps1', '.psm1', '.psd1'],
        interpreters: ['pwsh'],
        testFilePatterns: ['*.Tests.ps1'],
    },
    {
        id: 'html',
        name: 'HTML',
        extensions: ['.html', '.htm', '.xhtml'],
        noTestSplit: true,
    },
    {
        id: 'css',
        name: 'CSS',
        extensions: ['.css', '.scss', '.sass', '.less', '.styl', '.pcss', '.postcss'],
        noTestSplit: true,
    },
    {
        id: 'sql',
        name: 'SQL',
        extensions: ['.sql'],
        noTestSplit: true,
    },
    {
        id: 'svelte',
        name: 'Svelte',
        extensions: ['.svelte'],
        noTestSplit: true,
    },
    {
        id: 'vue',
        name: 'Vue',
        extensions: ['.vue'],
        noTestSplit: true,
    },
    {
        id: 'astro',
        name: 'Astro',
        extensions: ['.astro'],
        noTestSplit: true,
    },
    {
        id: 'groovy',
        name: 'Groovy',
        extensions: ['.groovy', '.gradle', '.gvy'],
        filenames: ['Jenkinsfile'],
        interpreters: ['groovy'],
    },
    {
        id: 'vb',
        name: 'Visual Basic',
        extensions: ['.vb', '.vbs', '.bas'],
    },
    {
        id: 'gdscript',
        name: 'GDScript',
        extensions: ['.gd'],
    },
    {
        id: 'nim',
        name: 'Nim',
        extensions: ['.nim', '.nims'],
    },
    {
        id: 'crystal',
        name: 'Crystal',
        extensions: ['.cr'],
    },
    {
        id: 'elm',
        name: 'Elm',
        extensions: ['.elm'],
    },
    {
        id: 'gleam',
        name: 'Gleam',
        extensions: ['.gleam'],
    },
    {
        id: 'purescript',
        name: 'PureScript',
        extensions: ['.purs'],
    },
    {
        id: 'rescript',
        name: 'ReScript',
        extensions: ['.res', '.resi'],
    },
    {
        id: 'coffeescript',
        name: 'CoffeeScript',
        extensions: ['.coffee'],
        interpreters: ['coffee'],
    },
    {
        id: 'fortran',
        name: 'Fortran',
        extensions: ['.f', '.for', '.f77', '.f90', '.f95', '.f03', '.f08'],
    },
    {
        id: 'pascal',
        name: 'Pascal',
        extensions: ['.pas', '.dpr', '.lpr'],
    },
    {
        id: 'ada',
        name: 'Ada',
        extensions: ['.adb', '.ads'],
    },
    {
        id: 'cobol',
        name: 'COBOL',
        extensions: ['.cob', '.cbl', '.cpy'],
    },
    {
        id: 'hdl',
        name: 'Verilog/VHDL',
        extensions: ['.sv', '.svh', '.vhd', '.vhdl'],
    },
    {
        id: 'assembly',
        name: 'Assembly',
        extensions: ['.s', '.asm', '.nasm'],
    },
    {
        id: 'gpu',
        name: 'Shaders/GPU',
        extensions: [
            '.glsl',
            '.vert',
            '.frag',
            '.geom',
            '.comp',
            '.tesc',
            '.tese',
            '.hlsl',
            '.wgsl',
            '.metal',
            '.gdshader',
            '.cl',
            '.cu',
            '.cuh',
        ],
    },
    {
        id: 'solidity',
        name: 'Solidity',
        extensions: ['.sol'],
        testFilePatterns: ['*.t.sol'],
    },
    {
        id: 'elisp',
        name: 'Emacs Lisp',
        extensions: ['.el', '.eld'],
        interpreters: ['emacs'],
        testFilePatterns: ['*-tests.el', '*-test.el'],
    },
    {
        id: 'lisp',
        name: 'Lisp/Scheme',
        extensions: ['.lisp', '.lsp', '.scm', '.ss', '.sld', '.rkt'],
        interpreters: ['guile', 'racket', 'sbcl'],
    },
    {
        id: 'vimscript',
        name: 'Vim script',
        extensions: ['.vim'],
        filenames: ['.vimrc', 'vimrc', '.gvimrc'],
    },
    {
        id: 'tcl',
        name: 'Tcl',
        extensions: ['.tcl', '.tm'],
        interpreters: ['tclsh', 'wish', 'expect'],
    },
    {
        id: 'batch',
        name: 'Batch',
        extensions: ['.bat', '.cmd'],
        noTestSplit: true,
    },
    {
        id: 'nix',
        name: 'Nix',
        extensions: ['.nix'],
    },
    {
        id: 'terraform',
        name: 'Terraform/HCL',
        extensions: ['.tf', '.tfvars', '.hcl', '.tofu'],
        testFilePatterns: ['*.tftest.hcl'],
    },
    {
        id: 'build',
        name: 'Build files',
        extensions: [
            '.mk',
            '.mak',
            '.am',
            '.m4',
            '.ac',
            '.cmake',
            '.ninja',
            '.gn',
            '.gni',
            '.bzl',
            '.bazel',
            '.star',
            '.dockerfile',
            '.just',
        ],
        filenames: [
            'Makefile',
            'makefile',
            'GNUmakefile',
            'Dockerfile',
            'Containerfile',
            'CMakeLists.txt',
            'justfile',
            'Justfile',
            'Earthfile',
            'Doxyfile',
            'BUILD',
            'WORKSPACE',
            'Tiltfile',
            'Kconfig',
            'meson.build',
            'meson.options',
            'meson_options.txt',
            'dune',
        ],
        interpreters: ['make', 'just'],
        noTestSplit: true,
    },
    {
        id: 'protobuf',
        name: 'Protobuf',
        extensions: ['.proto'],
        noTestSplit: true,
    },
    {
        id: 'graphql',
        name: 'GraphQL',
        extensions: ['.graphql', '.gql', '.graphqls'],
        noTestSplit: true,
    },
    {
        id: 'prisma',
        name: 'Prisma',
        extensions: ['.prisma'],
        noTestSplit: true,
    },
    {
        id: 'templates',
        name: 'Templates',
        extensions: [
            '.erb',
            '.ejs',
            '.eta',
            '.hbs',
            '.handlebars',
            '.mustache',
            '.jinja',
            '.jinja2',
            '.j2',
            '.liquid',
            '.twig',
            '.pug',
            '.haml',
            '.slim',
            '.tmpl',
            '.tpl',
            '.gotmpl',
            '.tt',
            '.ftl',
        ],
        noTestSplit: true,
    },
    {
        id: 'xaml',
        name: 'XAML',
        extensions: ['.xaml', '.axaml'],
        noTestSplit: true,
    },
    {
        id: 'razor',
        name: 'Razor',
        extensions: ['.razor', '.cshtml', '.vbhtml'],
        noTestSplit: true,
    },
    {
        id: 'jupyter',
        name: 'Jupyter',
        extensions: ['.ipynb'],
    },
    {
        id: 'translations',
        name: 'Translations',
        extensions: ['.po', '.pot', '.arb', '.resx', '.resw', '.xlf', '.xliff', '.strings', '.stringsdict'],
        noTestSplit: true,
        isMeta: true,
    },
    {
        // Shell sessions with expected output. They share `.t` with Perl, so only content tells them apart
        id: 'cram',
        name: 'Cram tests',
        extensions: [],
        testFilePatterns: ['*'],
    },
    {
        id: 'snapshots',
        name: 'Test snapshots',
        extensions: ['.snap', '.ambr'],
        testFilePatterns: ['*'],
        isMeta: true,
    },
    {
        id: 'docs',
        name: 'Docs',
        extensions: [
            '.md',
            '.mdx',
            '.rst',
            '.txt',
            '.adoc',
            '.asciidoc',
            '.markdown',
            '.mdown',
            '.mkd',
            '.mdc',
            '.cheatmd',
            '.org',
            '.tex',
            '.latex',
            '.sty',
            '.bib',
            '.texi',
            '.texinfo',
            '.textile',
            '.rdoc',
            '.pod',
            '.rmd',
            '.qmd',
            '.typ',
            '.wiki',
            '.1',
            '.2',
            '.3',
            '.4',
            '.5',
            '.6',
            '.7',
            '.8',
            '.9',
        ],
        noTestSplit: true,
        isMeta: true,
    },
    {
        id: 'config',
        name: 'Config/Data',
        extensions: [
            '.json',
            '.yaml',
            '.yml',
            '.toml',
            '.xml',
            '.ini',
            '.jsonc',
            '.json5',
            '.hujson',
            '.jsonl',
            '.ndjson',
            '.geojson',
            '.webmanifest',
            '.excalidraw',
            '.csv',
            '.tsv',
            '.conf',
            '.cfg',
            '.cnf',
            '.config',
            '.properties',
            '.env',
            '.edn',
            '.plist',
            '.pbxproj',
            '.xcscheme',
            '.xcworkspacedata',
            '.xcconfig',
            '.xcprivacy',
            '.entitlements',
            '.storyboard',
            '.xib',
            '.ui',
            '.sln',
            '.slnx',
            '.csproj',
            '.vbproj',
            '.fsproj',
            '.vcxproj',
            '.filters',
            '.props',
            '.targets',
            '.nuspec',
            '.ruleset',
            '.resolved',
            '.xsd',
            '.xsl',
            '.xslt',
            '.dtd',
            '.rng',
            '.rnc',
            '.wsdl',
            '.csl',
            '.manifest',
            '.service',
            '.timer',
            '.socket',
            '.desktop',
            '.cabal',
            '.opam',
        ],
        filenames: [
            'CODEOWNERS',
            'OWNERS',
            'OWNERS_ALIASES',
            'Caddyfile',
            'Procfile',
            'requirements.txt',
            'go.mod',
            'go.work',
            'dune-project',
        ],
        noTestSplit: true,
        isMeta: true,
    },
]

/** Build extension-to-language lookup. `.h` is assigned to C by default. */
const buildExtensionToLanguageMap = (): Map<string, LanguageDefinition> => {
    const map = new Map<string, LanguageDefinition>()
    for (const lang of languages) {
        for (const ext of lang.extensions) {
            if (!map.has(ext)) {
                map.set(ext, lang)
            }
        }
    }
    // .h defaults to C
    const cLang = languages.find((l) => l.id === 'c')
    if (cLang) {
        map.set('.h', cLang)
    }
    return map
}

const extensionToLanguageMap = buildExtensionToLanguageMap()

/** The ID that files we can't place get counted under. The UI folds them into the chart's "Other". */
export const unrecognizedLanguageId = 'other'

/** Get the language definition for a file extension, or undefined if unknown */
export const getLanguageByExtension = (ext: string): LanguageDefinition | undefined => {
    return extensionToLanguageMap.get(ext.toLowerCase())
}

/** Get all registered language definitions */
export const getLanguages = (): readonly LanguageDefinition[] => languages

const cppSourceExtensions = new Set(['.cpp', '.cc', '.cxx'])

/** Whether a lowercase extension marks a C++ source file, which turns `.h` headers in the same tree into C++. */
export const isCppSourceExtension = (ext: string): boolean => cppSourceExtensions.has(ext)

const buildCppExtensionMap = (): Map<string, LanguageDefinition> => {
    const map = new Map(extensionToLanguageMap)
    const cppLang = languages.find((l) => l.id === 'cpp')
    if (cppLang) map.set('.h', cppLang)
    return map
}

const cppExtensionMap = buildCppExtensionMap()

/**
 * The extension map for one commit tree: `.h` is C++ when that tree holds a `.cpp`/`.cc`/`.cxx` file, C otherwise.
 * Depends only on the current tree, so a day's counts never depend on history or processing order.
 */
export const resolveHeaderLanguage = (treeHasCppSources: boolean): ReadonlyMap<string, LanguageDefinition> =>
    treeHasCppSources ? cppExtensionMap : extensionToLanguageMap

const buildNameLookup = (field: 'filenames' | 'interpreters'): ReadonlyMap<string, LanguageDefinition> =>
    new Map(languages.flatMap((lang) => (lang[field] ?? []).map((name) => [name, lang] as const)))

const filenameToLanguageMap = buildNameLookup('filenames')
const interpreterToLanguageMap = buildNameLookup('interpreters')

const getBasename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

/** The extension including the dot, lowercase. `''` for extensionless files and plain dotfiles. */
export const getExtension = (path: string): string => {
    const base = getBasename(path)
    const dotIdx = base.lastIndexOf('.')
    return dotIdx <= 0 ? '' : base.slice(dotIdx).toLowerCase()
}

/** Suffixes that wrap a file of another kind: `config.h.in` is a C header, `.env.example` is config. */
const wrapperExtensions = new Set(['.in', '.example', '.sample', '.template', '.dist'])

/** Conventional files that carry an arbitrary suffix, such as `Dockerfile.dev`, `LICENSE-MIT`, or `ChangeLog.12`. */
const filenamePatterns: ReadonlyArray<readonly [RegExp, string]> = [
    [/^(Makefile|Dockerfile|Containerfile)[._-]/, 'build'],
    [/^(licen[cs]es?|copying|readme|changelog|authors)([._-].*)?$/i, 'docs'],
    // Uppercase only: a lowercase `install` or `news` is more likely a script
    [
        /^(COPYRIGHT|NOTICE|CONTRIBUTORS|MAINTAINERS|CREDITS|THANKS|CHANGES|HISTORY|NEWS|INSTALL|TODO|USAGE)([._-].*)?$/,
        'docs',
    ],
    // Any other dotfile is some tool's config: `.gitignore`, `.prettierrc`, `.env.local`
    [/^\./, 'config'],
]

const idToLanguageMap = new Map(languages.map((lang) => [lang.id, lang]))

/** Tell a file's language from its name alone. `extensionMap` comes from `resolveHeaderLanguage`. */
export const detectLanguageByPath = (
    path: string,
    extensionMap: ReadonlyMap<string, LanguageDefinition>,
): LanguageDefinition | undefined => {
    const base = getBasename(path)
    const ext = getExtension(base)
    const byName = filenameToLanguageMap.get(base) ?? extensionMap.get(ext)
    if (byName) return byName
    if (wrapperExtensions.has(ext)) {
        const unwrapped = detectLanguageByPath(base.slice(0, -ext.length), extensionMap)
        if (unwrapped) return unwrapped
    }
    const patternId = filenamePatterns.find(([pattern]) => pattern.test(base))?.[1]
    return patternId ? idToLanguageMap.get(patternId) : undefined
}

/** Whether a path's language flips between C and C++ with the tree it's in (`a.h`, `config.h.in`). */
export const isHeaderPath = (path: string): boolean =>
    detectLanguageByPath(path, extensionToLanguageMap) !== detectLanguageByPath(path, cppExtensionMap)

/** Tell a script's language from its shebang line. For files whose name says nothing. */
export const detectLanguageByContent = (content: string): LanguageDefinition | undefined => {
    if (!content.startsWith('#!')) return undefined
    const lineEnd = content.indexOf('\n')
    const words = content
        .slice(2, lineEnd === -1 ? undefined : lineEnd)
        .trim()
        .split(/\s+/)
    // `env` takes options (`-S`) and assignments (`FOO=1`) before the interpreter
    const command = getBasename(words[0]) === 'env' ? words.slice(1).find((word) => !/^-|=/.test(word)) : words[0]
    if (!command) return undefined
    const interpreter = getBasename(command)
    // `python3.12` → `python`
    return interpreterToLanguageMap.get(interpreter) ?? interpreterToLanguageMap.get(interpreter.replace(/[\d.]+$/, ''))
}

const perlPattern =
    /^(?:#!.*\bperl|(?:use|no|require|package)\s[^\n]*;|(?:my|our|local)\s*[$@%(]|BEGIN\s*\{|\s*print\s+["']|[$@%]\w+\s*=|=(?:pod|head1)\b)/m
const rakuPattern = /^use\s+v6/m
const cramPattern = /^ {2}\$ /m

/** For extensions that unrelated kinds of files share: the ID that the content points to, if any. */
const extensionToContentCheckMap = new Map<string, (content: string) => string | undefined>([
    // Qt Linguist translations are XML. No TypeScript file starts like this
    ['.ts', (content) => (/^\s*<(?:\?xml|!DOCTYPE TS|TS[\s>])/.test(content) ? 'translations' : 'typescript')],
    // Perl goes first: its heredocs may hold `  $ command` lines, while Cram indents any code it embeds
    [
        '.t',
        (content) => {
            if (perlPattern.test(content) && !rakuPattern.test(content)) return 'perl'
            return cramPattern.test(content) ? 'cram' : undefined
        },
    ],
])

/** The final say on a file's language, given what its path says (`detectLanguageByPath`) and its content. */
export const detectLanguage = (
    path: string,
    languageByPath: LanguageDefinition | undefined,
    content: string,
): LanguageDefinition | undefined => {
    const checkContent = languageByPath && extensionToContentCheckMap.get(getExtension(path))
    if (!checkContent) return languageByPath ?? detectLanguageByContent(content)
    const id = checkContent(content)
    return id ? idToLanguageMap.get(id) : detectLanguageByContent(content)
}

/** How the "Other" breakdown names an unrecognized file: by extension, or by filename when it has none. */
export const toUnrecognizedKey = (path: string): string => getExtension(path) || getBasename(path)

/**
 * Match a filename against a glob-style pattern.
 * Supports only simple patterns: `*` matches anything, rest is literal.
 */
export const matchPattern = (filename: string, pattern: string): boolean => {
    // Split pattern by '*' and match segments in order
    const parts = pattern.split('*')
    let pos = 0
    for (let i = 0; i < parts.length; i++) {
        const part = parts[i]
        if (i === 0) {
            // First segment must match from start
            if (!filename.startsWith(part)) return false
            pos = part.length
        } else if (i === parts.length - 1) {
            // Last segment must match at end
            if (!filename.endsWith(part)) return false
            // Ensure no overlap with already-consumed prefix
            if (filename.length - part.length < pos) return false
        } else {
            const idx = filename.indexOf(part, pos)
            if (idx === -1) return false
            pos = idx + part.length
        }
    }
    return true
}

/** Check if a filename matches any of the given test file patterns */
export const isTestFile = (filename: string, patterns: string[]): boolean => {
    return patterns.some((p) => matchPattern(filename, p))
}

/** Check if a file path passes through any test directory */
export const isInTestDir = (filePath: string, dirPatterns?: string[]): boolean => {
    const patterns = dirPatterns ?? defaultTestDirPatterns
    const parts = filePath.split('/')
    return parts.some((part) => patterns.includes(part))
}
