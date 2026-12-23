import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { beforeEach, expect, it, vi } from 'vitest'

const { host } = vi.hoisted(() => {
	const host = { listeners: {}, evalScript: () => {} }
	globalThis.CSInterface = class {
		addEventListener(type, listener) {
			host.listeners[type] ??= new Set()
			host.listeners[type].add(listener)
		}
		removeEventListener(type, listener) { host.listeners[type]?.delete(listener) }
		getSystemPath() { return '/' }
		getOSInformation() { return 'Mac OS X' }
		evalScript(script, callback) { host.evalScript(script); callback?.() }
	}
	return { host }
})

vi.mock('../helpers/ExtensionLoader', () => ({ default: Promise.resolve() }))

import { getProjectDataFromXMP, saveProjectDataToXMP } from '../helpers/CompositionsProvider'

let properties

beforeEach(() => {
	properties = {}
	class XMPMeta {
		static getNamespaceURI() { return 'bodymovin' }
		setProperty(_namespace, name, value) { properties[name.replace('bodymovin:', '')] = String(value) }
		getProperty(_namespace, name) { return name in properties ? { value: properties[name] } : undefined }
		serialize() { return '' }
	}
	const context = {
		app: { project: {} },
		ExternalObject: Object.assign(function () {}, { AdobeXMPScript: {} }),
		XMPMeta,
		$: { __bodymovin: {
			bm_eventDispatcher: {
				sendEvent(type, data) {
					for (const listener of host.listeners[type] ?? []) listener({ data: JSON.stringify(data) })
				},
			},
		} },
	}
	runInNewContext(readFileSync('bundle/jsx/JSON.jsx', 'utf8'), context)
	runInNewContext(readFileSync('bundle/jsx/utils/XMPParser.jsx', 'utf8'), context)
	host.evalScript = (script) => runInNewContext(script, context)
})

const project = (name) => ({ compositions: { 1: { name, destination: 'C:\\new\\temp\\u0041.json' } }, extraState: {} })

it.each([
	['double quotes', 'Comp "Two"'],
	['apostrophes', "it's"],
	['a line break and a tab', 'one\ntwo\tthree'],
	['backslashes next to quotes', '\\"a\\\\"'],
	['line separators', 'a\u2028b\u2029c "d"'],
	['percent signs', '%7B 100% "x"'],
	['Korean and emoji', '한글 😀 "인용"'],
	['a lone surrogate', 'a\ud800b'],
])('restores project settings whose name contains %s', async (_name, name) => {
	await saveProjectDataToXMP(project(name))
	expect(await getProjectDataFromXMP()).toEqual(project(name))
})

it.each(['Comp 1', "it's", 'a\\b', '100%', '한글 😀', 'a\u2028b'])('keeps the format that older versions read for %j', async (name) => {
	await saveProjectDataToXMP(project(name))
	expect(properties.config).toBe(JSON.stringify(project(name)).replaceAll('\\\\', '\\'))
	expect(await getProjectDataFromXMP()).toEqual(project(name))
})

it('reads settings saved by older versions', async () => {
	properties.config = '{"compositions":{"1":{"name":"Comp","destination":"C:\\new\\temp"}}}'
	expect(await getProjectDataFromXMP()).toEqual({ compositions: { 1: { name: 'Comp', destination: 'C:\\new\\temp' } } })
})
