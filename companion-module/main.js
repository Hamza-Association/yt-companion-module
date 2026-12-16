// @ts-check
import { InstanceBase, InstanceStatus, Regex, combineRgb, runEntrypoint } from '@companion-module/base'
// ws ships no type declarations and @types/ws is not in the module's dependency tree; the default
// export is the runtime WebSocket constructor. The surface we use (on/send/close/removeAllListeners)
// is exercised by integration, not the type checker.
// @ts-ignore
import WebSocket from 'ws'
import {
	apiHeaders,
	authErrorMessage,
	categoryChoices,
	changedImageFeedbacks,
	changedImageVariables,
	COMPANION_COLORS,
	formatLastError,
	frameOverdue,
	GO_WORKING,
	GO_IDLE,
	goAfterReconnect,
	presetMissingStyle,
	untilRead,
	goBody,
	goVariables,
	hasStudioLeftover,
	healthColor,
	imageFeedbackPng,
	isLinkDown,
	joinUrl,
	linkVariables,
	mapVariables,
	nextApiEnabled,
	nothingWillAir,
	plainVariables,
	offAirRefusal,
	prepareAnswer,
	prepareBody,
	pressAnswer,
	pressVariables,
	LIST_FEEDBACK_IDS,
	LINK_DOWN_HEALTH,
	PRESET_TEXT_SIZE,
	presetButtons,
	presetLabelStyle,
	presetChoices,
	STATE_FEEDBACK_IDS,
	streamChoices,
	wsHandshakeOptions,
	wsUrl,
	WATCHDOG_CHECK_MS,
	WATCHDOG_TIMEOUT_MS,
	answerRejection,
	lastErrorAfter,
	listsLastError,
	NO_PRESET_CHOSEN,
	presetChoicesOrNone,
	presetsChanged,
	KEEP_CURRENT_KEY,
	PRIVACY_SET_DEFAULT,
	updateStreamChoices,
	updateStreamFields,
	presetPressBody,
	toggleIgnoredByOldApp,
} from './src/transform.js'
import { UpgradeScripts } from './src/upgrades.js'

/**
 * The "Only when on air" option, shared by every action that writes to the resolved target
 * (issue 076).
 *
 * The split it guards: on air, a press lands on the broadcast that is airing — the encoder feeds
 * exactly one, so there is nothing to disambiguate. Off air, it lands on the app's best guess among
 * whatever upcoming broadcasts exist, which is a broadcast the operator never named. Both presses
 * look identical from the deck.
 *
 * Default off, deliberately: off-air presses are the normal way a show is set up, so switching this
 * on by default would refuse presses that work today and every existing install would need an
 * upgrade script. Left off, the option is absent from the button's options and the behaviour is
 * byte-for-byte what it was.
 * @type {import('@companion-module/base').CompanionInputFieldCheckbox}
 */
const ON_AIR_ONLY_OPTION = {
	type: 'checkbox',
	id: 'onAirOnly',
	label: 'Only when on air',
	default: false,
	tooltip:
		'Refuse this press unless a broadcast is airing. Off air the write lands on the broadcast the app ranked highest, which may not be the one you start \u2014 turn this on for keys you press mid-show. A press while the link to the app is down is refused too: the readings on the deck are then as old as the outage, so "on air" is not something the module knows. The refusal is logged and lands on $(ytmeta:last_error); nothing is sent.',
}

/**
 * Apply preset's own "Only when on air": the same option (same id, so existing keys keep their
 * setting), with what it means for a press that may create. The module refuses while nothing is
 * live; the server refuses a press that would land anywhere but the broadcast on air (eighth review
 * of #121).
 * @type {import('@companion-module/base').CompanionInputFieldCheckbox}
 */
const PRESET_ON_AIR_ONLY_OPTION = {
	...ON_AIR_ONLY_OPTION,
	tooltip:
		'Refuse this press unless it would update the broadcast on air. Nothing is created, and nothing else is changed: off air, or when this preset\u2019s press would create a broadcast or update one that is not live (a preset on another key while a show is live), it is refused and says what it would have done. A press while the link to the app is down is refused too. The refusal is logged and lands on $(ytmeta:last_error); nothing is sent.',
}

/**
 * Persisted instance config, as edited in Companion's module settings (see getConfigFields).
 * `token` is the device token a hosted deployment issues (PRD-15 §2); it is optional, and blank on
 * a LAN install. Optional because an upgraded connection may not have the key at all until
 * `seedDeviceToken` has run — see src/upgrades.js.
 * @typedef {{ url: string, token?: string }} ModuleConfig
 */

/**
 * Extracts a log-friendly message from a caught value. Catch bindings are `unknown` under strict
 * typing, so this narrows: an Error yields its message, anything else is stringified.
 * @param {unknown} err
 * @returns {string}
 */
function errText(err) {
	return err instanceof Error ? err.message : String(err)
}

/**
 * A middleware preset, as returned by /api/dashboard/presets.
 * @typedef {{ id: string, title?: string, slug?: string }} Preset
 */

/**
 * A named middleware list item (category or bound stream), `{ id, title }`.
 * @typedef {{ id: string, title?: string }} NamedItem
 */

/** A refusal from the prepare route: already logged, said on last_error by the catch. */
class PrepareRefused extends Error {}

/**
 * Companion module for the YouTube Live Metadata Control middleware.
 *
 * Its reason to exist: Companion's Generic HTTP module can bind the `displayLabel` text (fine for
 * a Latin slug or title, boxes for an Arabic one), but it has no way to put the middleware's Arabic title/slug PNGs onto a key. This module
 * adds two advanced feedbacks that return those PNGs via `png64`, plus variables, boolean
 * feedbacks and the action bus — so an Arabic title shows correctly as an image, not tofu boxes.
 *
 * Transport: it holds a persistent WebSocket to /api/feedback/ws (like the OBS module holds an
 * obs-websocket connection). The server pushes a `state` frame on connect and on every change, so
 * updates are instant and cost zero YouTube quota. Actions are HTTP POSTs to the action bus; the
 * server pushes a fresh state after each mutation, so we never poll.
 *
 * @augments {InstanceBase<ModuleConfig>}
 */
class YtMiddlewareInstance extends InstanceBase {
	// Instance state is declared as fields (not just assigned in init) so `checkJs` sees a concrete,
	// non-undefined type for each — a property only ever assigned inside a method infers `T | undefined`.
	/** @type {ModuleConfig} */
	config = { url: '', token: '' }
	/** @type {Record<string, any>} last DashboardState pushed over the WS */
	latest = {}
	/** @type {Preset[]} */
	presets = []
	/** @type {NamedItem[]} */
	categories = []
	/** @type {NamedItem[]} */
	streams = []
	reconnectDelay = 1000
	destroyed = false
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	reconnectTimer = undefined
	/** @type {any} ws WebSocket instance (the `ws` package ships no type declarations) */
	ws = undefined
	/** @type {import('./src/transform.js').LinkState} state-socket link, as the keys see it */
	link = 'disconnected'
	/**
	 * @type {number | undefined} when the open socket last carried anything, on the monotonic clock
	 * (performance.now): a wall-clock step (NTP, waking from sleep) must not read as silence
	 */
	lastFrameAt = undefined
	/** @type {ReturnType<typeof setInterval> | undefined} the no-frame watchdog (see `watchLink`) */
	watchdogTimer = undefined
	/** @type {string | undefined} set while the server is refusing this module's credential */
	authError = undefined
	/** @type {string} the last prepare-and-go answer (PRD-18): ''/working/ready/refused/failed */
	goState = ''
	/** Whether the preset list was read from the app: until then a key's preset is not known missing. */
	presetsKnown = false
	/** How long a prepare-and-go press waits for Companion to show its `go_state` (see `commitGo`). */
	goCommitTimeoutMs = 2000
	/**
	 * The prepare-and-go presses, one after another. Two presses at once let one's Logic: If read the
	 * other's answer; queued, each press's callback returns with its own answer shown (review of #108).
	 * @type {Promise<unknown>}
	 */
	goQueue = Promise.resolve()
	/** Prepare-and-go presses running or queued: what `onLinkUp` asks before it resets the GO key. */
	goPresses = 0

	/**
	 * Every variable this module sets passes through here, so the server's bidi isolates come out
	 * of its sentences (`plainVariables`: the message variables only, never a title). One override
	 * rather than a call at each of the dozen sites, so a new message path cannot forget it.
	 * @param {import('@companion-module/base').CompanionVariableValues} values
	 */
	setVariableValues(values) {
		super.setVariableValues(plainVariables(values))
	}

	/** @param {ModuleConfig} config */
	async init(config) {
		this.config = config
		this.latest = {}
		this.presets = []
		/** @type {Record<string, string>} preset id → its label as a base64 PNG, for the apply keys */
		this.presetLabels = {}
		this.categories = []
		this.streams = []
		this.reconnectDelay = 1000
		this.destroyed = false
		this.link = 'disconnected'
		this.authError = undefined
		this.defineVariables()
		this.defineFeedbacks()
		this.defineActions()
		this.definePresets()
		// last_error starts blank. A failed action sets it and the next action that lands clears it (or
		// puts its warning there); state frames never touch it (issue 029).
		this.setVariableValues({
			dashboard_url: this.config.url,
			last_error: '',
			...linkVariables(this.link),
			...LINK_DOWN_HEALTH,
		})
		await this.refreshLists()
		this.connectWs()
	}

	async destroy() {
		this.destroyed = true
		this.setLink('disconnected')
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = undefined
		}
		this.closeWs()
	}

	/**
	 * The health the keys show: the last frame's, but none while the link is down — that reading is
	 * as old as the outage (tester report 4). The health feedbacks read this, `health` the same.
	 * @returns {string | undefined}
	 */
	healthReading() {
		return isLinkDown(this.link) ? undefined : this.latest?.health
	}

	/** @param {ModuleConfig} config */
	async configUpdated(config) {
		this.config = config
		this.setVariableValues({ dashboard_url: this.config.url })
		await this.refreshLists()
		this.connectWs()
	}

	/** @returns {import('@companion-module/base').SomeCompanionConfigField[]} */
	getConfigFields() {
		return [
			{
				type: 'static-text',
				id: 'info',
				width: 12,
				label: 'About',
				value:
					'Connects to the YouTube Live Metadata Control middleware over a live WebSocket (instant push, no polling). Point this at the same host that serves the dashboard. The slug/title image feedbacks render Arabic correctly on a key.',
			},
			{
				type: 'textinput',
				id: 'url',
				label: 'Middleware base URL',
				width: 8,
				default: 'http://localhost:8080',
				regex: Regex.SOMETHING,
			},
			{
				type: 'textinput',
				id: 'token',
				label: 'Device token',
				width: 8,
				default: '',
				// No regex: the field is legitimately empty on a LAN install, and a hosted token's
				// exact shape is the server's business, not a pattern to re-declare here.
				tooltip:
					'Paste the device token an admin created for this machine (Settings → Machines on the dashboard). It is shown once. Leave blank for a local install with no accounts.',
			},
			{
				type: 'static-text',
				id: 'target_help',
				width: 12,
				label: 'Where a press lands',
				value:
					'On air, a press lands on the broadcast that is airing \u2014 the encoder feeds exactly one, so there is nothing to disambiguate. Off air, it lands on the app\u2019s best guess among the upcoming broadcasts on the channel, which may not be the one you start; the Broadcasts page is where that guess is settled, by pinning the right one. $(ytmeta:target_state) says which of the two you are in, $(ytmeta:target_title) names the broadcast, and any action can be set to refuse an off-air press with "Only when on air". Apply preset follows its own rule: it updates the broadcast that will air when OBS starts (the live one, else the pinned one, either only when on the preset\u2019s key; else one waiting on the preset\u2019s key, else the default key (any key for a Keep preset), with auto-start on, starting within the app\u2019s reuse window), or creates one starting now when none will. $(ytmeta:press_text) says which. With "Only when on air" it only ever updates the broadcast on air.',
			},
			{
				type: 'static-text',
				id: 'token_help',
				width: 12,
				label: '',
				value:
					'The token is sent on both the HTTP actions and the WebSocket handshake. On a hosted server with accounts, leaving this blank leaves the preset/category/stream dropdowns empty and the connection in Authentication failure: the grace period covers only the actions and the live socket, never the lists.',
			},
		]
	}

	// --- HTTP ---------------------------------------------------------------

	headers() {
		return apiHeaders(this.config.token)
	}

	/**
	 * Refuses a press that asked to happen only on air, while nothing is on air (issue 076).
	 *
	 * The refusal is the same shape `prepare_broadcast` already uses for a press that could not have
	 * worked: nothing leaves the module, a warning is logged, and the reason reaches
	 * `$(ytmeta:last_error)` so it is readable from the deck rather than only from Companion's log.
	 * @param {string} actionId
	 * @param {Record<string, any>} options
	 * @returns {boolean} true when the press was refused and must go no further
	 */
	refusedOffAir(actionId, options) {
		const message = offAirRefusal(options, this.latest, this.link)
		if (!message) return false
		this.log('warn', `${actionId}: ${message}`)
		this.setVariableValues({ last_error: formatLastError({ code: 'NOT_ON_AIR', message }) })
		return true
	}

	/**
	 * POSTs to the middleware action bus. A press the server refused, or that never reached it, is
	 * reported as a failed action: logged, put on `$(ytmeta:last_error)`, and thrown, so Companion
	 * logs the action as failed instead of counting it a success. The bus answers HTTP 200 with
	 * `success:false` in the body, so without the throw a refused press looked like one that worked.
	 * @param {string} path
	 * @param {Record<string, any>} [body]
	 */
	async postAction(path, body) {
		/** @type {any} */
		let json
		/** @type {{ ok: boolean, status: number, path: string }} */
		let http
		try {
			const res = await fetch(joinUrl(this.config.url, path), {
				method: 'POST',
				headers: this.headers(),
				body: JSON.stringify(body ?? {}),
			})
			json = await res.json().catch(() => ({}))
			http = { ok: res.ok, status: res.status, path }
			if (!res.ok) this.noteAuthFailure(res.status)
			// No poll here: the server pushes a fresh state frame over the WS after every mutation.
		} catch (err) {
			const message = errText(err)
			this.log('error', `${path} failed: ${message}`)
			// A transport failure is still a failed action: record it on `last_error` too.
			const lastError = formatLastError({ message: `${path} failed: ${message}` })
			this.setVariableValues({ last_error: lastError })
			throw new Error(lastError)
		}
		// The refusal (e.g. INVALID_PRESET, MISSING_TEMPLATE_VARS — issue 029), the warning of a press
		// that landed with part of it left undone, or blank once a press lands cleanly.
		this.setVariableValues({ last_error: lastErrorAfter(json, http) })
		const rejection = answerRejection(json, http)
		if (rejection) {
			this.log('warn', `${path} rejected: ${rejection}`)
			throw new Error(rejection)
		}
		if (json?.warning) this.log('warn', `${path}: ${json.warning}`)
		return json
	}

	/**
	 * Refuses a preset press whose key names no preset — a newly added action, never configured.
	 * Nothing is sent; the reason goes on `$(ytmeta:last_error)` and the action fails.
	 * @param {string} actionId
	 * @param {unknown} presetId
	 */
	refuseNoPreset(actionId, presetId) {
		if (presetId) return
		this.log('warn', `${actionId}: ${NO_PRESET_CHOSEN}`)
		const lastError = formatLastError({ code: 'INVALID_REQUEST', message: NO_PRESET_CHOSEN })
		this.setVariableValues({ last_error: lastError })
		throw new Error(lastError)
	}

	/**
	 * Creates the broadcast (issue 063), and says out loud what came back.
	 *
	 * Not routed through `postAction`, for two reasons the operator feels. The prepare route answers
	 * with an HTTP status rather than the action bus's always-200 envelope \u2014 a refused insert is a
	 * 409 \u2014 and, more importantly, a preparation can half-land: the broadcast exists on the channel
	 * with a public link while the bind did not happen. That comes back as a 200 with a `warning`,
	 * and reporting it as success would leave a key showing green over a broadcast the encoder can
	 * never reach. Both halves are logged, and the failure half reaches `last_error` so a key can
	 * carry it \u2014 which is how riding mode (issue 061) shows up on the deck: YouTube refusing the
	 * channel, in YouTube's own words, rather than a press that silently did nothing.
	 *
	 * No refresh afterwards: the server pushes a fresh state frame, and the prepared readout rides
	 * it, so the feedback and `$(ytmeta:prepared_url)` update themselves.
	 * @param {Record<string, any>} body
	 */
	async prepareBroadcast(body) {
		const path = '/api/dashboard/broadcasts/prepare'
		try {
			const res = await fetch(joinUrl(this.config.url, path), {
				method: 'POST',
				headers: this.headers(),
				body: JSON.stringify(body),
			})
			const json = /** @type {any} */ (await res.json().catch(() => ({})))
			if (!res.ok) {
				this.noteAuthFailure(res.status)
				const error = json?.error ?? { message: `HTTP ${res.status}` }
				this.log('warn', `${path} rejected: ${error.code ?? 'unknown'} ${error.message ?? ''}`)
				// A refusal fails the action, as on the action bus, so Companion does not count it done.
				throw new PrepareRefused(formatLastError(error))
			}
			// A half-made preparation goes on last_error (pressing again makes a second public link
			// rather than fixing the first); a notice about a whole one is only logged (prepareAnswer).
			const answer = prepareAnswer(json)
			for (const line of answer.logs) this.log(line.level, line.level === 'warn' ? `${path}: ${line.text}` : line.text)
			this.setVariableValues({ last_error: answer.lastError })
		} catch (err) {
			const lastError =
				err instanceof PrepareRefused ? err.message : formatLastError({ message: `${path} failed: ${errText(err)}` })
			if (!(err instanceof PrepareRefused)) this.log('error', lastError)
			this.setVariableValues({ last_error: lastError })
			throw new Error(lastError)
		}
	}

	/**
	 * Asks the middleware to make sure the show will air (PRD-18), and records its answer on
	 * `$(ytmeta:go_state)`.
	 *
	 * The answer is what a button's next step, OBS Start Streaming, is gated on. That is why it is
	 * awaited (a sequential Action Group waits for this callback before the next step), and why
	 * anything short of the server saying `ready` in words, a dropped connection included, reads
	 * `failed`.
	 * @param {Record<string, any>} body
	 */
	async prepareAndGo(body) {
		const path = '/api/dashboard/broadcasts/prepare-and-go'
		try {
			const res = await fetch(joinUrl(this.config.url, path), {
				method: 'POST',
				headers: this.headers(),
				body: JSON.stringify(body),
			})
			const json = /** @type {any} */ (await res.json().catch(() => ({})))
			if (!res.ok) this.noteAuthFailure(res.status)
			const go = goVariables(res.status, json)
			this.log(go.go_state === 'ready' ? 'info' : 'warn', `prepare_and_go: ${go.go_state} — ${go.go_message}`)
			// A ready press clears the last error, as every action that lands does (issue 029).
			this.setVariableValues({
				last_error:
					go.go_state === 'ready' ? '' : formatLastError(json?.error ?? { code: 'GO_REFUSED', message: go.go_message }),
			})
			await this.commitGo(go)
		} catch (err) {
			const message = errText(err)
			this.log('error', `${path} failed: ${message}`)
			this.setVariableValues({ last_error: formatLastError({ message: `${path} failed: ${message}` }) })
			await this.commitGo({ go_state: 'failed', go_message: `Not going live: the app could not be reached (${message}).` })
		}
	}

	/** @param {{ go_state: string, go_message: string }} go */
	setGo(go) {
		this.goState = go.go_state
		this.setVariableValues(go)
		this.checkFeedbacks('go_state')
	}

	/**
	 * Sets the prepare-and-go answer and waits until Companion itself reads it back, so the Action
	 * Group's next step (Logic: If `go_state` = ready) sees this press's answer and never the last
	 * one's. Companion applies a module's variable values up to 20 ms after they arrive, and runs
	 * the next step as soon as this callback resolves (see `untilRead`). Answers whether Companion
	 * showed it in time.
	 * @param {{ go_state: string, go_message: string }} go
	 */
	async commitGo(go) {
		this.setGo(go)
		const replaced = () => this.goState !== go.go_state
		const shown = await untilRead(() => this.parseVariablesInString(`$(${this.label}:go_state)`), go.go_state, {
			timeoutMs: this.goCommitTimeoutMs,
			intervalMs: 5,
			stop: replaced,
		})
		if (!shown && replaced()) {
			this.log('warn', `prepare_and_go: stopped waiting for go_state = ${go.go_state}: it was replaced by "${this.goState}"`)
		} else if (!shown) {
			this.log('warn', `prepare_and_go: Companion did not show go_state = ${go.go_state} within ${this.goCommitTimeoutMs} ms`)
		}
		return shown
	}

	/**
	 * Runs one prepare-and-go press after any still running (see `goQueue`).
	 * @param {Record<string, any>} options
	 */
	pressGo(options) {
		this.goPresses++
		const run = this.goQueue.then(() => this.runGo(options)).finally(() => {
			this.goPresses--
		})
		this.goQueue = run.catch(() => {})
		return run
	}

	/**
	 * One prepare-and-go press, from `working` to its answer.
	 * @param {Record<string, any>} options
	 */
	async runGo(options) {
		// First, before anything can fail: a `ready` left over from the last press must never
		// be what the next step of the group reads. So nothing is sent until Companion itself
		// reads `working`: a press it cannot confirm that for creates nothing and fails.
		if (!(await this.commitGo(GO_WORKING))) {
			const message = `Companion did not show go_state = working within ${this.goCommitTimeoutMs} ms, so nothing was sent.`
			this.setGo({ go_state: 'failed', go_message: `Not going live: ${message}` })
			const lastError = formatLastError({ code: 'GO_NOT_CONFIRMED', message })
			this.setVariableValues({ last_error: lastError })
			throw new Error(lastError)
		}
		// From here on `working` is what Companion shows, so every way out ends on an answer: a throw
		// that skipped this left the GO key on `working` for good (review of #108).
		try {
			const { body, error } = goBody(
				{
					presetId: options.presetId,
					privacyStatus: options.privacyStatus,
					streamId: options.streamId,
					start: await this.parseVariablesInString(String(options.start ?? '')),
				},
				Date.now(),
			)
			if (error || !body) {
				await this.commitGo({ go_state: 'refused', go_message: error ?? 'Nothing to send.' })
				return
			}
			await this.prepareAndGo(body)
		} catch (err) {
			const message = errText(err)
			this.log('error', `prepare_and_go failed: ${message}`)
			this.setVariableValues({ last_error: formatLastError({ message: `prepare_and_go failed: ${message}` }) })
			await this.commitGo({ go_state: 'failed', go_message: `Not going live: ${message}` })
			throw err
		}
	}

	/**
	 * Fetches the preset/category/stream lists over HTTP (each independently, tolerating failure)
	 * and re-defines the actions and feedbacks so the dropdowns repopulate. Called on init, configUpdated and the
	 * refresh_lists action — never on a timer.
	 * @returns {Promise<string[]>} the lists that could not be read, as `path (reason)`
	 */
	async refreshLists() {
		// Cleared up front so a fixed token clears the status on the next refresh, and re-set by
		// `noteAuthFailure` if the server refuses us again.
		this.authError = undefined
		/** @type {string[]} */
		const failures = []
		const presets = await this.getJson('/api/dashboard/presets', null, failures)
		// A failed read keeps the last list: it says nothing about which presets exist.
		if (Array.isArray(presets)) {
			this.presets = presets
			this.presetsKnown = true
		}
		this.presetLabels = await this.getJson('/api/feedback/preset-labels', {}, failures)
		this.categories = await this.getJson('/api/dashboard/categories', [], failures)
		this.streams = await this.getJson('/api/dashboard/streams', [], failures)
		this.defineActions()
		// The feedbacks carry preset dropdowns too (Active preset is…, Preset deleted…, the preset
		// label image). Defined only in init, before the list was read, they offered no presets.
		this.defineFeedbacks()
		this.definePresets()
		this.checkFeedbacks(...LIST_FEEDBACK_IDS)
		// The variables that read the preset list (active_preset_title) were last set from the old
		// one: a rename would otherwise show only on the next state frame.
		this.setVariableValues(mapVariables(this.latest, this.presets, this.link))
		if (this.authError) this.updateStatus(InstanceStatus.AuthenticationFailure, this.authError)
		return failures
	}

	/**
	 * The Refresh lists press: re-reads the lists, then says on `last_error` how that went — blank
	 * when every list was read, as any action that lands clears it; the lists it could not read, and
	 * a failed action, otherwise (tester report 4, item 14).
	 */
	async pressRefreshLists() {
		const failures = await this.refreshLists()
		const lastError = listsLastError(failures, this.authError)
		this.setVariableValues({ last_error: lastError })
		if (lastError) throw new Error(lastError)
	}

	/**
	 * Records an HTTP refusal that was an authentication failure, so it reaches the operator instead
	 * of dissolving into three warn logs and empty dropdowns. Grace mode does not cover the
	 * `/api/dashboard/*` list routes, so this is the ordinary outcome of a blank or wrong token on a
	 * seeded deployment — the socket comes up, the lists do not.
	 * @param {number} status
	 */
	noteAuthFailure(status) {
		const message = authErrorMessage(status, this.config.token)
		if (!message) return
		this.authError = message
		this.log('error', message)
		this.setVariableValues({ last_error: formatLastError({ code: 'UNAUTHENTICATED', message }) })
		this.updateStatus(InstanceStatus.AuthenticationFailure, message)
	}

	/**
	 * GETs and parses JSON from a middleware endpoint, returning `fallback` on any failure.
	 * @param {string} path
	 * @param {any} fallback
	 * @param {string[]} [failures] collects `path (reason)` when the read fails
	 * @returns {Promise<any>}
	 */
	async getJson(path, fallback, failures) {
		try {
			const res = await fetch(joinUrl(this.config.url, path), { headers: this.headers() })
			if (!res.ok) {
				this.noteAuthFailure(res.status)
				throw new Error(`HTTP ${res.status}`)
			}
			return await res.json()
		} catch (err) {
			this.log('warn', `GET ${path} failed: ${errText(err)}`)
			failures?.push(`${path} (${errText(err)})`)
			return fallback
		}
	}

	/**
	 * Drives the middleware's master API switch (kill switch) via PUT /api/dashboard/service. Unlike
	 * the action bus this route is a PUT that returns the new service state (not the `{success}`
	 * envelope), and the server emits a change so the fresh state arrives over the WS.
	 * @param {boolean} enabled
	 */
	async setApiEnabled(enabled) {
		const path = '/api/dashboard/service'
		/** @type {any} */
		let json
		/** @type {{ ok: boolean, status: number, path: string }} */
		let http
		try {
			const res = await fetch(joinUrl(this.config.url, path), {
				method: 'PUT',
				headers: this.headers(),
				body: JSON.stringify({ apiEnabled: enabled }),
			})
			json = await res.json().catch(() => ({}))
			http = { ok: res.ok, status: res.status, path }
			if (!res.ok) this.noteAuthFailure(res.status)
		} catch (err) {
			this.log('error', `API switch failed: ${errText(err)}`)
			const lastError = formatLastError({ message: `${path} failed: ${errText(err)}` })
			this.setVariableValues({ last_error: lastError })
			throw new Error(lastError)
		}
		// As every other press: blank once it lands, the refusal when it does not (tester report 4).
		this.setVariableValues({ last_error: lastErrorAfter(json, http) })
		const rejection = answerRejection(json, http)
		if (rejection) {
			this.log('warn', `API switch rejected: ${rejection}`)
			throw new Error(rejection)
		}
		this.log('info', `API master switch → ${enabled ? 'enabled' : 'disabled'}`)
		// No poll: the PUT emits a change, so a fresh state frame lands over the WS.
	}

	// --- WebSocket ----------------------------------------------------------

	connectWs() {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer)
			this.reconnectTimer = undefined
		}
		this.closeWs()
		this.updateStatus(InstanceStatus.Connecting)
		this.setLink('connecting')
		let ws
		try {
			// The handshake carries the same bearer credential as the HTTP calls: the server checks
			// both surfaces, so a token on only one of them authenticates nothing (PRD-15 §4).
			ws = new WebSocket(wsUrl(this.config.url), wsHandshakeOptions(this.config.token))
		} catch (err) {
			this.updateStatus(InstanceStatus.ConnectionFailure, errText(err))
			this.setLink('disconnected')
			this.scheduleReconnect()
			return
		}
		this.ws = ws

		ws.on('open', () => {
			// A socket that came up does not mean the credential is good: grace mode admits a tokenless
			// socket while the list routes stay refused, so a standing auth failure outranks Ok here.
			if (this.authError) this.updateStatus(InstanceStatus.AuthenticationFailure, this.authError)
			else this.updateStatus(InstanceStatus.Ok)
			this.setLink('connected')
			this.watchLink()
			this.onLinkUp()
			this.reconnectDelay = 1000
			// Any inbound frame forces the server to resend current state — belt-and-suspenders resync.
			try {
				ws.send('resync')
			} catch {
				// ignore — a fresh connection always gets an unsolicited state frame anyway
			}
		})

		// Anything the server sends is a sign of life: a frame, or the ping that rides with each one.
		ws.on('ping', () => {
			this.lastFrameAt = performance.now()
		})
		ws.on('message', (data) => {
			this.lastFrameAt = performance.now()
			let msg
			try {
				msg = JSON.parse(data.toString())
			} catch {
				return
			}
			if (msg?.event !== 'state') return
			this.onState(msg.state ?? {})
		})

		ws.on('close', () => this.onWsDown('WebSocket closed'))
		ws.on('error', (err) => this.onWsDown(errText(err)))
	}

	/**
	 * Takes in one state frame from the socket. A frame saying the app's preset list changed also
	 * re-reads the lists, so a preset saved in the dashboard reaches the dropdowns without anyone
	 * pressing Refresh lists.
	 * @param {Record<string, any>} next
	 */
	onState(next) {
		const presetsMoved = presetsChanged(this.latest, next)
		const images = changedImageFeedbacks(this.latest, next)
		const imageVariables = changedImageVariables(this.latest, next)
		this.latest = next
		this.setVariableValues({ ...mapVariables(this.latest, this.presets, this.link), ...imageVariables })
		this.checkFeedbacks(...STATE_FEEDBACK_IDS, ...images)
		if (presetsMoved) {
			this.refreshLists().catch((err) => this.log('warn', `refreshing the preset list failed: ${errText(err)}`))
		}
	}

	/**
	 * The link to the app came up: on start, after a drop, after the app restarted. The GO key goes
	 * back to idle (see goAfterReconnect), so it never shows a `ready` the app may no longer stand
	 * behind.
	 */
	onLinkUp() {
		const go = goAfterReconnect(this.goPresses > 0)
		if (go) this.setGo({ ...go })
	}

	/**
	 * Starts the no-frame watchdog for the socket that just opened. The server sends a frame at
	 * least every 25 s, so a socket silent for `WATCHDOG_TIMEOUT_MS` is a frozen app process
	 * (tester report 4). Its close never comes, so without this the link read "connected" over
	 * variables that never moved. (An old process left behind after a restart keeps sending frames,
	 * so this does not catch it; the app now closes the socket when it shuts down.)
	 */
	watchLink() {
		this.stopWatchdog()
		this.lastFrameAt = performance.now()
		this.watchdogTimer = setInterval(() => {
			if (frameOverdue(this.lastFrameAt, performance.now())) this.dropSilentLink()
		}, WATCHDOG_CHECK_MS)
	}

	stopWatchdog() {
		if (this.watchdogTimer) {
			clearInterval(this.watchdogTimer)
			this.watchdogTimer = undefined
		}
		this.lastFrameAt = undefined
	}

	/** The socket went silent: cut it, show the link down, and reconnect. */
	dropSilentLink() {
		const message = `No word from the app for ${Math.round(WATCHDOG_TIMEOUT_MS / 1000)} s — reconnecting`
		this.log('warn', message)
		// Terminated, not closed: a close waits for an answer a stopped server never sends.
		this.closeWs({ terminate: true })
		this.onWsDown(message)
	}

	/** @param {string} message */
	onWsDown(message) {
		this.stopWatchdog()
		if (this.destroyed) return
		this.updateStatus(InstanceStatus.ConnectionFailure, message)
		this.setLink('disconnected')
		this.scheduleReconnect()
	}

	/**
	 * Records the state-socket link and pushes it out to the keys. Companion's connections list
	 * already shows `updateStatus`, but nobody watches that mid-show — the operator is looking at a
	 * deck. Hosted, a dropped socket no longer means "the laptop is off"; it means the link crossed
	 * the internet and the internet blinked, while the stream itself carries on fine. Every key
	 * bound to a state variable is now showing the last thing it heard, so the link has to say so.
	 * @param {import('./src/transform.js').LinkState} next
	 */
	setLink(next) {
		if (this.link === next) return
		this.link = next
		// Health goes with the link: while it is down the last frame's reading is as old as the
		// outage, so it reads unknown (see mapVariables), and the frame's again once the link is up.
		// So does what the next preset press would do.
		const { health, health_message } = mapVariables(this.latest, this.presets, next)
		this.setVariableValues({ ...linkVariables(next), health, health_message, ...pressVariables(this.latest, next) })
		this.checkFeedbacks('link_down', 'health_state', 'health_color', 'press_action')
	}

	scheduleReconnect() {
		if (this.destroyed || this.reconnectTimer) return
		const delay = this.reconnectDelay
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined
			this.connectWs()
		}, delay)
		this.reconnectDelay = Math.min(10000, this.reconnectDelay * 2)
	}

	/** @param {{ terminate?: boolean }} [opts] terminate: drop the socket at once, without a close handshake */
	closeWs({ terminate = false } = {}) {
		this.stopWatchdog()
		if (this.ws) {
			// Drop listeners first so a close during teardown doesn't schedule a reconnect.
			this.ws.removeAllListeners()
			// Then handle errors again: closing a socket that is still connecting emits one ("closed
			// before the connection was established"), and an unhandled 'error' crashes the module —
			// on a config save or a disable mid-handshake (tester report 4).
			this.ws.on('error', () => {})
			try {
				if (terminate) this.ws.terminate()
				else this.ws.close()
			} catch {
				// already closed
			}
			this.ws = undefined
		}
	}

	// --- Definitions --------------------------------------------------------

	defineVariables() {
		this.setVariableDefinitions([
			{ variableId: 'display_label', name: 'Button label (slug / title / id / Custom)' },
			{ variableId: 'live_title', name: 'Live broadcast title (may be Arabic)' },
			{ variableId: 'active_preset_id', name: 'Active preset id' },
			{ variableId: 'active_preset_title', name: 'Active preset title' },
			{ variableId: 'is_live', name: 'On Air' },
			{ variableId: 'no_target', name: 'No broadcast target' },
			{ variableId: 'privacy', name: 'Privacy status' },
			{ variableId: 'health', name: 'Health (ok/degraded/offline/auth_error; unknown while the link is down)' },
			{ variableId: 'health_message', name: 'Health message' },
			{ variableId: 'busy', name: 'Action in progress' },
			{ variableId: 'api_enabled', name: 'API master switch enabled' },
			{ variableId: 'quota_used', name: 'YouTube quota used' },
			{ variableId: 'quota_limit', name: 'YouTube quota limit' },
			{ variableId: 'quota_remaining', name: 'YouTube quota remaining' },
			{
				variableId: 'undo_label',
				name: 'What Undo goes back to; after a press on another broadcast, that Undo reverts the earlier change on the target, not that press',
			},
			{
				variableId: 'undo_state',
				name: 'What Undo would do: nothing, ready, to public (a privacy it would change), or earlier (the last press was on another broadcast)',
			},
			{ variableId: 'target_conflict', name: 'Target conflict code (blank when unambiguous)' },
			{ variableId: 'target_conflict_message', name: 'Target conflict explanation' },
			{
				variableId: 'target_state',
				name: 'Where the next press lands (live/pinned/guessed/unknown/none)',
			},
			{ variableId: 'target_title', name: 'Title of the broadcast the next press would hit' },
			{ variableId: 'target_label', name: 'Where the next press lands, in words ("Best guess")' },
			{ variableId: 'ingestion_state', name: 'Signal in (receiving/problems/no-data/unknown)' },
			{ variableId: 'ingestion_label', name: 'Signal in, in words ("Receiving video")' },
			{ variableId: 'ingestion_key', name: 'Ingestion key the reading is about' },
			{ variableId: 'ingestion_checked_at', name: 'When the signal was last read (ISO)' },
			{ variableId: 'prepared_state', name: 'Prepared broadcast (prepared/otherKey/notEncoderKey/airsFirst/unbound/none)' },
			{ variableId: 'prepared_label', name: 'Prepared, in words ("Prepared and bound")' },
			{ variableId: 'prepared_title', name: 'Prepared broadcast title' },
			{ variableId: 'prepared_url', name: 'Prepared broadcast share link' },
			{ variableId: 'prepared_start', name: 'Prepared broadcast scheduled start (ISO)' },
			{ variableId: 'prepared_id', name: 'Prepared broadcast id' },
			{ variableId: 'air_state', name: 'If OBS starts now (on-air/will-air/contested/nothing/unknown)' },
			{ variableId: 'air_label', name: 'If OBS starts now, in words ("Nothing will air")' },
			{ variableId: 'air_title', name: 'Title of the broadcast that would air' },
			{ variableId: 'studio_leftovers', name: 'Broadcasts on the OBS key that this app did not make (count)' },
			{ variableId: 'studio_leftover_title', name: 'Title of the first one (auto-start first)' },
			{ variableId: 'press_action', name: 'What a preset press would do (update/create/none; unknown while the link is down)' },
			{ variableId: 'press_title', name: 'Title of the broadcast a preset press would update' },
			{ variableId: 'press_text', name: 'What a preset press would do, short and with no title ("Updates", "Creates new", "Creates new (next in 3d)", "Paused")' },
			{ variableId: 'last_press', name: 'What the last preset press did ("Created “…” — link" / "Updated “…”")' },
			{ variableId: 'go_state', name: 'Last prepare-and-go answer (working/ready/refused/failed)' },
			{ variableId: 'go_message', name: 'Last prepare-and-go answer, in words' },
			{ variableId: 'last_error', name: 'Last action error (code + message)' },
			{ variableId: 'dashboard_url', name: 'Dashboard base URL' },
			{ variableId: 'link', name: 'Server link (connected/connecting/disconnected)' },
			{ variableId: 'link_up', name: 'Server link is up' },
			// The two Arabic-safe PNGs as data URIs, for an Image element on a Companion 5 button
			// (image property as the expression $(ytmeta:slug_png)). Set only when the picture changes.
			{ variableId: 'slug_png', name: 'Button label image (PNG data URI, for an Image element)' },
			{ variableId: 'title_png', name: 'Live title image (PNG data URI, for an Image element)' },
			{
				variableId: 'press_title_png',
				name: 'What a preset press updates, as an image (PNG data URI, for an Image element; blank for a create)',
			},
		])
	}

	defineFeedbacks() {
		this.setFeedbackDefinitions({
			// Advanced feedbacks returning png64 — the Arabic-safe images that justify this module.
			slug_image: {
				type: 'advanced',
				name: 'Image: button label (slug)',
				description: 'Draws the slug/label PNG (Arabic-safe) onto the button.',
				options: [],
				callback: () => {
					const png64 = imageFeedbackPng('slug_image', this.latest)
					return png64 ? { png64 } : {}
				},
			},
			title_image: {
				type: 'advanced',
				name: 'Image: full live title',
				description: 'Draws the full broadcast-title PNG (Arabic-safe) onto the button.',
				options: [],
				callback: () => {
					const png64 = imageFeedbackPng('title_image', this.latest)
					return png64 ? { png64 } : {}
				},
			},
			press_title_image: {
				type: 'advanced',
				name: 'Image: what a preset press updates',
				description:
					'Draws the title of the broadcast the next preset press updates as a PNG (Arabic-safe), as $(ytmeta:press_title) names it. Blank when the press would create one or do nothing; $(ytmeta:press_text) says which.',
				options: [],
				callback: () => {
					const png64 = imageFeedbackPng('press_title_image', this.latest)
					return png64 ? { png64 } : {}
				},
			},
			preset_label_image: {
				type: 'advanced',
				name: 'Image: a preset\u2019s label',
				description:
					'Draws the chosen preset\u2019s label (its slug, or its title when it has none) as a PNG, Arabic-safe. The apply keys of presets with an Arabic label use it. Read with the preset list, which follows the app on its own when a preset is saved or renamed.',
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset',
						default: '',
						choices: presetChoices(this.presets),
					},
				],
				callback: (fb) =>
					presetLabelStyle(this.presetLabels, String(fb.options.presetId ?? ''), this.presetsKnown ? this.presets : null),
			},
			preset_missing: {
				type: 'advanced',
				name: 'Preset deleted: show NO PRESET',
				description:
					'Shows NO PRESET on the key once the chosen preset is no longer in the app, instead of the deleted preset\u2019s label. The ready-made apply keys end with it.',
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset',
						default: '',
						choices: presetChoices(this.presets),
					},
				],
				callback: (fb) => presetMissingStyle(this.presetsKnown ? this.presets : null, String(fb.options.presetId ?? '')),
			},
			on_air: {
				type: 'boolean',
				name: 'On Air',
				description: 'True while the broadcast is live.',
				defaultStyle: { bgcolor: COMPANION_COLORS.onAir, color: combineRgb(255, 255, 255) },
				options: [],
				callback: () => Boolean(this.latest?.status?.isLive),
			},
			busy: {
				type: 'boolean',
				name: 'Busy (action in progress)',
				description: 'True while the middleware is applying a change.',
				defaultStyle: { bgcolor: COMPANION_COLORS.busy, color: combineRgb(255, 255, 255) },
				options: [],
				callback: () => Boolean(this.latest?.busy),
			},
			api_disabled: {
				type: 'boolean',
				name: 'API disabled (kill switch)',
				description: 'True when the middleware master switch is off.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [],
				callback: () => this.latest?.apiEnabled === false,
			},
			target_conflict: {
				type: 'boolean',
				name: 'Target conflict (wrong broadcast may air)',
				description:
					'True when the middleware cannot be sure the broadcast it edits is the one that goes to air — a stray upcoming event, two broadcasts on one stream key, or the target changing on its own. Amber, not red: YouTube is reachable, the aim is not certain.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [],
				callback: () => Boolean(this.latest?.targetConflict),
			},
			target_is_guessed: {
				type: 'boolean',
				name: 'Target is a guess (off air)',
				description:
					'True when nothing is on air and nothing is pinned, so the next press lands on whichever upcoming broadcast the app ranked highest — a broadcast nobody named. On air this is false: the encoder feeds exactly one broadcast, so the target is not in doubt. Distinct from "Target conflict", which fires only when the app can see evidence its aim is wrong; this fires whenever the aim was inferred at all. $(ytmeta:target_title) names the broadcast.',
				defaultStyle: { bgcolor: COMPANION_COLORS.targetGuess, color: combineRgb(255, 255, 255) },
				options: [],
				callback: () => this.latest?.target?.state === 'guessed',
			},
			health_state: {
				type: 'boolean',
				name: 'Health state is…',
				description: 'True when the middleware health matches the selected value.',
				defaultStyle: { bgcolor: combineRgb(200, 120, 0), color: combineRgb(255, 255, 255) },
				options: [
					{
						type: 'dropdown',
						id: 'which',
						label: 'Health',
						default: 'degraded',
						choices: [
							{ id: 'ok', label: 'ok' },
							{ id: 'degraded', label: 'degraded' },
							{ id: 'offline', label: 'offline' },
							{ id: 'auth_error', label: 'auth_error' },
						],
					},
				],
				callback: (fb) => this.healthReading() === fb.options.which,
			},
			health_color: {
				type: 'advanced',
				name: 'Health color (auto)',
				description:
					'Recolors the key to match the current middleware health: green ok, amber degraded, slate offline, red auth_error. While the link to the app is down the health is not known, so the key keeps its own colour.',
				options: [],
				callback: () => {
					const health = this.healthReading()
					if (!health) return {}
					return { bgcolor: healthColor(health), color: combineRgb(255, 255, 255) }
				},
			},
			link_down: {
				type: 'boolean',
				name: 'Server unreachable (no live link)',
				description:
					'True whenever the module is not holding the state socket — connecting, reconnecting or given up. Everything else on the deck is then a stale reading, and a key press goes nowhere. Add this to any key whose value you would otherwise trust.',
				defaultStyle: { bgcolor: COMPANION_COLORS.linkDown, color: combineRgb(255, 255, 255) },
				options: [],
				callback: () => isLinkDown(this.link),
			},
			ingestion_state: {
				type: 'boolean',
				name: 'Signal in is…',
				description:
					'True when YouTube\'s view of the ingestion key matches the selected state — is video actually arriving? This is the mid-show "is it stuck on preparing?" question, answered on a key. It is not health: the middleware can be perfectly connected to YouTube while nothing at all is arriving from the encoder. Amber by default, because the states worth putting on a key are the ones that are not "receiving".',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [
					{
						type: 'dropdown',
						id: 'which',
						label: 'Signal in',
						default: 'no-data',
						choices: [
							{ id: 'receiving', label: 'Receiving video' },
							{ id: 'problems', label: 'Arriving with problems' },
							{ id: 'no-data', label: 'Nothing arriving' },
							{ id: 'unknown', label: 'Not known' },
						],
					},
				],
				callback: (fb) => this.latest?.ingestion?.state === fb.options.which,
			},
			prepared_state: {
				type: 'boolean',
				name: 'Prepared broadcast is…',
				description:
					'True when the next broadcast this app created is in the selected state — the pre-show "is tonight made, and will the encoder reach it?" question, answered on a key instead of in Studio. "Prepared, not bound" is the one worth a key of its own: the broadcast exists and its link works, but nothing the encoder sends will arrive on it. Amber by default, because the state that needs a key is the one that is not ready.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [
					{
						type: 'dropdown',
						id: 'which',
						label: 'Prepared',
						default: 'unbound',
						choices: [
							{ id: 'prepared', label: 'Prepared and bound' },
							{ id: 'otherKey', label: 'Prepared, on another key' },
							{ id: 'notEncoderKey', label: "Prepared, not on the encoder's key" },
							{ id: 'airsFirst', label: 'Prepared, another airs first' },
							{ id: 'unbound', label: 'Prepared, not bound' },
							{ id: 'none', label: 'Nothing prepared' },
						],
					},
				],
				callback: (fb) => this.latest?.prepared?.state === fb.options.which,
			},
			air_state: {
				type: 'boolean',
				name: 'Will anything air? is… (PRD-18)',
				description:
					'True when the air readout is in the selected state. "Two could air" is the one worth a colour of its own: two broadcasts are on the OBS key and YouTube, not this app, picks which one airs. Amber by default, because that needs the operator now.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [
					{
						type: 'dropdown',
						id: 'which',
						label: 'Air',
						default: 'contested',
						choices: [
							{ id: 'on-air', label: 'On air' },
							{ id: 'will-air', label: 'Will air' },
							{ id: 'contested', label: 'Two could air' },
							{ id: 'nothing', label: 'Nothing will air' },
							{ id: 'unknown', label: 'Not known' },
						],
					},
				],
				callback: (fb) => (this.latest?.air?.state ?? 'unknown') === fb.options.which,
			},
			press_action: {
				type: 'boolean',
				name: 'A preset press would… (update/create/none)',
				description:
					'True when the next preset press would do the selected thing: update the broadcast that will air, create a new one starting now (none will air), or nothing (the API is paused, the channel is not read yet, or there is no key to create with). Not known while the link to the app is down.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [
					{
						type: 'dropdown',
						id: 'which',
						label: 'Press would',
						default: 'none',
						choices: [
							{ id: 'update', label: 'Update a broadcast' },
							{ id: 'create', label: 'Create a new one' },
							{ id: 'none', label: 'Do nothing' },
							{ id: 'unknown', label: 'Not known' },
						],
					},
				],
				callback: (fb) => pressVariables(this.latest, this.link).press_action === fb.options.which,
			},
			nothing_will_air: {
				type: 'boolean',
				name: 'Nothing will air (PRD-18)',
				description:
					'True when no upcoming broadcast is both on the key OBS pushes to and set to start on its own, so starting OBS sends video that YouTube puts on nothing. That is what happened in Test 4 with Studio closed. False while the app has not read the channel yet: not known is not nothing. Amber, the colour for "needs you now": red means on air on every key.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [],
				callback: () => nothingWillAir(this.latest),
			},
			studio_leftover: {
				type: 'boolean',
				name: 'Studio leftover on the OBS key (PRD-18)',
				description:
					'True when a broadcast this app did not make is attached to the key OBS pushes to. Usually Studio made it when its Stream tab was opened, with the previous show’s title, and often public. YouTube, not this app, decides which of two such broadcasts airs. $(ytmeta:studio_leftover_title) names it. Delete it on the Broadcasts page; the app never deletes it for you.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [],
				callback: () => hasStudioLeftover(this.latest),
			},
			go_state: {
				type: 'boolean',
				name: 'Prepare-and-go answer is… (PRD-18)',
				description:
					'True when the last prepare-and-go press ended in the selected state. "Ready" means a broadcast of this app’s is on the OBS key and starting OBS airs it; anything else means OBS must not start. $(ytmeta:go_message) says why.',
				defaultStyle: { bgcolor: COMPANION_COLORS.apiOff, color: combineRgb(0, 0, 0) },
				options: [
					{
						type: 'dropdown',
						id: 'which',
						label: 'Answer',
						default: 'refused',
						choices: [
							{ id: 'working', label: 'Working' },
							{ id: 'ready', label: 'Ready (OBS may start)' },
							{ id: 'refused', label: 'Refused' },
							{ id: 'failed', label: 'Failed' },
						],
					},
				],
				callback: (fb) => this.goState === fb.options.which,
			},
			active_preset: {
				type: 'boolean',
				name: 'Active preset is…',
				description: 'True when the selected preset is the active one — highlights its key.',
				defaultStyle: { bgcolor: COMPANION_COLORS.activePreset, color: combineRgb(255, 255, 255) },
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset',
						default: '',
						choices: presetChoices(this.presets),
					},
				],
				callback: (fb) => Boolean(fb.options.presetId) && this.latest?.activePresetId === fb.options.presetId,
			},
		})
	}

	defineActions() {
		this.setActionDefinitions({
			apply_preset: {
				name: 'Apply preset',
				description:
					'One press: updates the broadcast that will air (the live one or the pinned one when on the preset\u2019s key, or the one about to start on the preset\u2019s key, else the default key; any key for a Keep preset), or creates one starting now when none will. $(ytmeta:last_press) says which. With "Only when on air" it only ever updates the broadcast on air. A public preset: a broadcast it creates is public at once; off air, on one that is not pinned or prepared here, the whole press is refused and nothing is written.',
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset',
						// None until chosen: a new key must not apply whichever preset sorts first.
						default: '',
						choices: presetChoicesOrNone(this.presets),
					},
					{
						type: 'textinput',
						id: 'vars',
						label: 'Template vars (JSON, optional)',
						default: '',
						useVariables: true,
					},
					PRESET_ON_AIR_ONLY_OPTION,
				],
				callback: async (a) => {
					// What the press did, on a key: blank first, while it is in flight and whoever refuses it
					// (this module or the server), so "Created" from an earlier press never reads as this
					// one's answer (fifteenth review of #121, item 1).
					this.setVariableValues({ last_press: '' })
					this.refuseNoPreset('apply_preset', a.options.presetId)
					if (this.refusedOffAir('apply_preset', a.options)) return
					/** @type {Record<string, any> | undefined} */
					let vars
					const raw = (await this.parseVariablesInString(String(a.options.vars ?? ''))).trim()
					if (raw) {
						try {
							vars = JSON.parse(raw)
						} catch (err) {
							this.log('warn', `apply_preset: ignoring invalid vars JSON: ${errText(err)}`)
						}
					}
					// "Only when on air" travels too: only the server knows where the press lands.
					const body = presetPressBody(a.options, vars)
					const json = await this.postAction('/api/action/preset', body)
					const done = pressAnswer(json)
					// With a warning (its broadcast is not on the OBS key, so it won't air), `last_press` says it
					// after what landed, and postAction has put it on `last_error` (tenth review of #121).
					if (done) this.log(json?.warning ? 'warn' : 'info', `apply_preset: ${done}`)
					this.setVariableValues({ last_press: done ?? '' })
				},
			},
			request_fill: {
				name: 'Request fill (popup on dashboard / phone push)',
				// Refused, not answered as done, when nothing would show it (caveat rules, 2026-12-15).
				description:
					'Pops the fill dialog on every open dashboard, and sends a phone push when one is set up. With no dashboard open and no phone push set up it is refused, with the reason on $(ytmeta:last_error).',
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset',
						default: '',
						choices: presetChoicesOrNone(this.presets),
					},
				],
				// A key can't prompt for input (Companion has no open-URL action either), so this asks the
				// middleware to surface the fill page instead: any open dashboard pops the fill dialog, and
				// with ntfy configured server-side the operator's phone gets a tap-to-open notification.
				callback: (a) => {
					this.refuseNoPreset('request_fill', a.options.presetId)
					return this.postAction('/api/dashboard/fill-request', { presetId: a.options.presetId })
				},
			},
			prepare_broadcast: {
				name: 'Prepare tonight\u2019s broadcast',
				description:
					'Creates the broadcast on YouTube from a preset, binds it to the ingestion key OBS already holds, and puts its share link on $(ytmeta:prepared_url). A deliberate press \u2014 it puts a public link into the world \u2014 and never a side effect of applying a preset.',
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset',
						// Blank by default, and clearable: this action puts a public link into the world, so
						// the preset is a choice the operator makes rather than whichever one happens to sort
						// first. The blank entry is also the only way to reach the title-only path below.
						default: '',
						choices: [{ id: '', label: '\u2014 none (use the title below) \u2014' }, ...presetChoices(this.presets)],
					},
					{
						type: 'textinput',
						id: 'start',
						label: 'Start time (19:30, +45m, now, or a full date and time)',
						default: '19:30',
						useVariables: true,
						tooltip:
							'A clock time means tonight, in this machine\u2019s time zone \u2014 already past by under an hour it stays today, past by more it rolls to tomorrow. YouTube requires a start time on every broadcast it creates.',
					},
					{
						type: 'textinput',
						id: 'vars',
						label: 'Template vars (JSON, optional)',
						default: '',
						useVariables: true,
					},
					{
						type: 'textinput',
						id: 'title',
						label: 'Title (overrides the preset\u2019s \u2014 required when no preset is chosen)',
						default: '',
						useVariables: true,
					},
					{
						type: 'dropdown',
						id: 'privacyStatus',
						label: 'Privacy',
						default: '',
						choices: [
							{ id: '', label: '\u2014 the preset\u2019s, else Settings (Privacy for new broadcasts); refused if that is Public \u2014' },
							{ id: 'public', label: 'public' },
							{ id: 'unlisted', label: 'unlisted' },
							{ id: 'private', label: 'private' },
						],
					},
					{ type: 'dropdown', id: 'category', label: 'Category', default: '', choices: categoryChoices(this.categories) },
					{ type: 'dropdown', id: 'streamId', label: 'Ingestion key to bind', default: '', choices: streamChoices(this.streams) },
				],
				callback: async (a) => {
					const { body, error, warning } = prepareBody(
						{
							presetId: a.options.presetId,
							vars: await this.parseVariablesInString(String(a.options.vars ?? '')),
							title: await this.parseVariablesInString(String(a.options.title ?? '')),
							privacyStatus: a.options.privacyStatus,
							category: a.options.category,
							streamId: a.options.streamId,
							start: await this.parseVariablesInString(String(a.options.start ?? '')),
						},
						Date.now(),
					)
					if (warning) this.log('warn', `prepare_broadcast: ${warning}`)
					if (error || !body) {
						// Refused before the request: creating a broadcast is a write that puts a public link
						// into the world, so a press that could not have worked never becomes one.
						const message = error ?? 'Nothing to prepare.'
						this.log('warn', `prepare_broadcast: ${message}`)
						const lastError = formatLastError({ code: 'INVALID_REQUEST', message })
						this.setVariableValues({ last_error: lastError })
						throw new Error(lastError)
					}
					return this.prepareBroadcast(body)
				},
			},
			prepare_and_go: {
				name: 'Prepare and go (make sure the show will air)',
				description:
					'Makes sure a broadcast of this app’s is on the OBS key with auto-start on: reuses one already prepared, otherwise creates one from the preset. It never starts OBS. It sets $(ytmeta:go_state) to "ready" only when starting OBS will air that broadcast; it refuses when something public that nothing asked for could air. To start OBS from the same key, put this in an Action Group (Sequential) followed by Logic: If $(ytmeta:go_state) = ready → OBS: Start Streaming. See the help.',
				options: [
					{
						type: 'dropdown',
						id: 'presetId',
						label: 'Preset (makes one if none is prepared, and tells which prepared broadcast is this show’s)',
						default: '',
						choices: [{ id: '', label: '— none (reuse only) —' }, ...presetChoices(this.presets)],
					},
					{
						type: 'textinput',
						id: 'start',
						label: 'Start time if one is made (now, 19:30, +45m, or a full date and time)',
						default: 'now',
						useVariables: true,
					},
					{
						type: 'dropdown',
						id: 'privacyStatus',
						label: 'Privacy if one is made',
						default: '',
						choices: [
							{ id: '', label: '— the preset’s, else Settings (Privacy for new broadcasts); refused if that is Public —' },
							{ id: 'public', label: 'public' },
							{ id: 'unlisted', label: 'unlisted' },
							{ id: 'private', label: 'private' },
						],
					},
					{ type: 'dropdown', id: 'streamId', label: 'Ingestion key OBS pushes to', default: '', choices: streamChoices(this.streams) },
				],
				callback: (a) => this.pressGo(a.options),
			},
			update: {
				name: 'Update live metadata',
				options: [
					{ type: 'textinput', id: 'title', label: 'Title (required)', default: '', useVariables: true },
					{ type: 'textinput', id: 'description', label: 'Description', default: '', useVariables: true },
					{
						type: 'dropdown',
						id: 'privacyStatus',
						label: 'Privacy',
						default: '',
						choices: [
							{ id: '', label: '— unchanged —' },
							{ id: 'public', label: 'public' },
							{ id: 'unlisted', label: 'unlisted' },
							{ id: 'private', label: 'private' },
						],
					},
					{ type: 'dropdown', id: 'category', label: 'Category', default: '', choices: categoryChoices(this.categories) },
					{
						type: 'dropdown',
						id: 'streamBoundId',
						label: 'Stream key',
						// New actions keep the key the broadcast has. '' (the default key from Settings) is what
						// buttons saved before this hold, and they keep doing what they did.
						default: KEEP_CURRENT_KEY,
						choices: updateStreamChoices(this.streams),
					},
					ON_AIR_ONLY_OPTION,
				],
				callback: async (a) => {
					if (this.refusedOffAir('update', a.options)) return
					const title = (await this.parseVariablesInString(String(a.options.title ?? ''))).trim()
					if (!title) {
						this.log('warn', 'update: title is required — skipping')
						return
					}
					/** @type {Record<string, any>} */
					const body = { title }
					const description = (await this.parseVariablesInString(String(a.options.description ?? ''))).trim()
					if (description) body.description = description
					if (a.options.privacyStatus) body.privacyStatus = a.options.privacyStatus
					if (a.options.category) body.category = a.options.category
					Object.assign(body, updateStreamFields(a.options.streamBoundId))
					return this.postAction('/api/action/update', body)
				},
			},
			privacy_toggle: {
				// Named for what happens to unlisted, the case that changed (QA of #124, note 2). The id stays,
				// so keys on the deck keep working with no upgrade script.
				name: 'Privacy: toggle (unlisted/private \u2192 public, public \u2192 private)',
				// As the dashboard's Toggle privacy: unlisted goes public, so this is the "start unlisted, go
				// public once live" key (caveat rules, 2026-12-15). Off air the public guard still applies.
				// Not a hide key: the Go private preset is (review of #124, item 3).
				description:
					'Public becomes private; private and unlisted become public, as on the dashboard. On air it makes the live broadcast public. Before going live it only makes a pinned or prepared broadcast public, and a guess is refused. Not a way to hide a stream: pressed on an unlisted broadcast it makes it public. To hide, use Privacy: set \u2192 private (the Go private preset).',
				options: [ON_AIR_ONLY_OPTION],
				callback: async (a) => {
					if (this.refusedOffAir('privacy_toggle', a.options)) return
					// unlistedTo: an app answering a key that does not send it keeps unlisted -> private, which
					// is what an older module's description promises (QA of #124, note 1).
					// Sent for every toggle key, the ones already on a deck included: the owner's decision
					// (2026-12-16), so no upgrade script and no option. Go private is the key that hides.
					const before = this.latest?.status?.privacyStatus
					const json = await this.postAction('/api/action/privacy', { mode: 'toggle', unlistedTo: 'public' })
					// An app older than 2.16.0 drops unlistedTo and took unlisted to private: say so, since
					// the key's name says public (second review of #124, item 2).
					const oldApp = toggleIgnoredByOldApp(before, json)
					if (oldApp) {
						this.log('warn', `privacy_toggle: ${oldApp}`)
						this.setVariableValues({ last_error: oldApp })
					}
					return json
				},
			},
			privacy_set: {
				name: 'Privacy: set',
				options: [
					{
						type: 'dropdown',
						id: 'status',
						label: 'Status',
						// Only for newly added actions: keys already on the deck keep the status they were saved with.
						default: PRIVACY_SET_DEFAULT,
						choices: [
							{ id: 'public', label: 'public' },
							{ id: 'unlisted', label: 'unlisted' },
							{ id: 'private', label: 'private' },
						],
					},
					ON_AIR_ONLY_OPTION,
				],
				callback: (a) => {
					if (this.refusedOffAir('privacy_set', a.options)) return
					return this.postAction('/api/action/privacy', { status: a.options.status })
				},
			},
			undo: {
				name: 'Undo last change',
				options: [],
				callback: () => this.postAction('/api/action/undo', {}),
			},
			refresh: {
				name: 'Refresh from YouTube',
				options: [],
				callback: () => this.postAction('/api/action/refresh', {}),
			},
			refresh_lists: {
				name: 'Refresh lists (presets, categories, streams)',
				options: [],
				callback: () => this.pressRefreshLists(),
			},
			api_switch_set: {
				name: 'API master switch (kill switch): set',
				options: [
					{
						type: 'dropdown',
						id: 'enabled',
						label: 'API',
						default: 'true',
						choices: [
							{ id: 'true', label: 'enabled' },
							{ id: 'false', label: 'disabled' },
						],
					},
				],
				callback: (a) => this.setApiEnabled(a.options.enabled === 'true'),
			},
			api_switch_toggle: {
				name: 'API master switch (kill switch): toggle',
				options: [],
				callback: () => this.setApiEnabled(nextApiEnabled(this.latest)),
			},
		})
	}

	/**
	 * Publishes the Presets tab: drag-drop button templates. One "Apply preset" button per
	 * middleware preset (self-labelled, wired to apply + active-highlight — regenerated whenever the
	 * lists refresh), plus a fixed "State & controls" set built from this module's own actions and
	 * feedbacks. Re-run on init and after refreshLists so new presets appear without a reconnect.
	 */
	definePresets() {
		const white = combineRgb(255, 255, 255)
		const black = combineRgb(0, 0, 0)
		// Every key has one look at rest: the same dark surface, white text at PRESET_TEXT_SIZE, a
		// label line and then a value line. Colour is kept for state, one colour per meaning: red on
		// air, amber needs attention (black text), green ready, blue working, violet the active
		// preset, magenta no link to the app.
		const idle = COMPANION_COLORS.presetIdle
		const size = PRESET_TEXT_SIZE
		const attention = { bgcolor: COMPANION_COLORS.apiOff, color: black }
		/**
		 * Builds a single "State & controls" preset button.
		 * @param {string} name
		 * @param {string} text
		 * @param {number} bgcolor
		 * @param {string} [actionId]
		 * @param {any} [feedback]
		 * @returns {import('@companion-module/base').CompanionButtonPresetDefinition}
		 */
		const util = (name, text, bgcolor, actionId, feedback) => ({
			type: 'button',
			category: 'State & controls',
			name,
			style: { text, size, color: white, bgcolor },
			steps: [{ down: actionId ? [{ actionId, options: {} }] : [], up: [] }],
			feedbacks: feedback ? [feedback, linkDownOverlay] : [linkDownOverlay],
		})
		// Overlaid *last* on every key that shows middleware state. Companion 5 turns these preset
		// feedbacks into style overrides and applies them from the top of the list down, so the
		// lowest active one wins (EntityListPoolButton.getFeedbackStyleOverrides at v5.1.4). Its user
		// guide says 4.x was the other way round, but the 4.x code also merged top down with the last
		// one winning (FeedbackStyleBuilder at v4.2.4), so last is right on both.
		// src/presets.test.js fails if this overlay is not last.
		//
		// A key still reading "ON AIR" in tally red while the module has no link is the exact failure
		// PRD-15 §4 is about: the stream is fine, the reading is minutes old, and the operator has no
		// way to tell from the deck.
		const linkDownOverlay = {
			feedbackId: 'link_down',
			options: {},
			style: { bgcolor: COMPANION_COLORS.linkDown, color: white },
		}
		this.setPresetDefinitions({
			// The preset keys show which preset is active, so they carry the overlay too
			...withOverlay(presetButtons(this.presets), linkDownOverlay),
			link_indicator: {
				type: 'button',
				category: 'State & controls',
				name: 'Server link',
				style: { text: 'LINK\\n$(ytmeta:link)', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [linkDownOverlay],
			},
			live_title_image: {
				type: 'button',
				category: 'State & controls',
				name: 'Arabic-safe live title (image)',
				style: { text: '', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [{ feedbackId: 'title_image', options: {} }, linkDownOverlay],
			},
			press_title_image: {
				type: 'button',
				category: 'State & controls',
				name: 'Arabic-safe: what a preset press updates (image)',
				style: { text: '', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [{ feedbackId: 'press_title_image', options: {} }, linkDownOverlay],
			},
			slug_label_image: {
				type: 'button',
				category: 'State & controls',
				name: 'Arabic-safe button label (image)',
				style: { text: '', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [{ feedbackId: 'slug_image', options: {} }, linkDownOverlay],
			},
			on_air_indicator: {
				type: 'button',
				category: 'State & controls',
				name: 'On-air indicator',
				// The title as the Arabic-safe image: as text, an Arabic title is a row of boxes
				style: { text: '', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [
					{ feedbackId: 'title_image', options: {} },
					{ feedbackId: 'on_air', options: {}, style: { bgcolor: COMPANION_COLORS.onAir, color: white } },
					linkDownOverlay,
				],
			},
			// Public becomes private, private and unlisted become public: the "go public once live" key,
			// not a way to hide a stream (review of #124, item 3). Go private, below, is that key.
			privacy_toggle_btn: util(
				'Privacy toggle (public ↔ private; unlisted goes public)',
				'PRIVACY\\n$(ytmeta:privacy)',
				idle,
				'privacy_toggle',
			),
			// The hide key: always private, whatever the broadcast was, so a press never makes anything
			// public (review of #124, item 3).
			go_private_btn: {
				...util('Go private (hide the broadcast)', 'GO\\nPRIVATE', idle),
				steps: [{ down: [{ actionId: 'privacy_set', options: { status: 'private', onAirOnly: false } }], up: [] }],
			},
			undo_btn: {
				// What a press would do, not the title it would put back: an Arabic title is a row of
				// boxes on a key. "nothing" when it would be refused, "to public" when it changes privacy
				...util('Undo last change', 'UNDO\\n$(ytmeta:undo_state)', idle, 'undo'),
			},
			refresh_cache_btn: util('Refresh from YouTube', 'REFRESH', idle, 'refresh'),
			refresh_lists_btn: util('Refresh lists', 'REFRESH\\nLISTS', idle, 'refresh_lists'),
			api_switch_btn: {
				...util('API kill switch (toggle)', 'API\\nON/OFF', idle, 'api_switch_toggle', {
					feedbackId: 'api_disabled',
					options: {},
					style: attention,
				}),
			},
			prepare_btn: {
				type: 'button',
				category: 'State & controls',
				name: 'Prepare tonight\u2019s broadcast',
				style: { text: 'PREPARE\\n$(ytmeta:prepared_state)', size, color: white, bgcolor: idle },
				// Options left at their defaults on purpose: the preset and the start time are the two
				// things the operator has to choose, and a button that guessed them would create a
				// public broadcast from a guess.
				steps: [{ down: [{ actionId: 'prepare_broadcast', options: {} }], up: [] }],
				feedbacks: [
					{ feedbackId: 'prepared_state', options: { which: 'unbound' }, style: attention },
					linkDownOverlay,
				],
			},
			prepared_indicator: {
				type: 'button',
				category: 'State & controls',
				name: 'Prepared broadcast',
				style: { text: 'NEXT SHOW\\n$(ytmeta:prepared_label)', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [
					// Green only when it is bound to the key it was prepared for; amber for the half-finished
					// preparation and for a bind that landed on another key, the readings this key exists for.
					{
						feedbackId: 'prepared_state',
						options: { which: 'prepared' },
						style: { bgcolor: healthColor('ok'), color: white },
					},
					{ feedbackId: 'prepared_state', options: { which: 'otherKey' }, style: attention },
					// The encoder, started on its key, does not reach it (tester report 4, item 3).
					{ feedbackId: 'prepared_state', options: { which: 'notEncoderKey' }, style: attention },
					{ feedbackId: 'prepared_state', options: { which: 'airsFirst' }, style: attention },
					{ feedbackId: 'prepared_state', options: { which: 'unbound' }, style: attention },
					linkDownOverlay,
				],
			},
			air_indicator: {
				type: 'button',
				category: 'State & controls',
				name: 'Will anything air? (PRD-18)',
				style: { text: 'AIR\\n$(ytmeta:air_label)', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [
					// Amber, not red: red is on air on every key, and "nothing will air" is the opposite
					{ feedbackId: 'studio_leftover', options: {}, style: attention },
					{ feedbackId: 'nothing_will_air', options: {}, style: attention },
					{ feedbackId: 'air_state', options: { which: 'contested' }, style: attention },
					linkDownOverlay,
				],
			},
			press_indicator: {
				type: 'button',
				category: 'State & controls',
				name: 'What a preset press does',
				style: { text: 'PRESET\\n$(ytmeta:press_text)', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [
					// Amber when a press would do nothing: that is the reading the key exists for.
					{ feedbackId: 'press_action', options: { which: 'none' }, style: attention },
					linkDownOverlay,
				],
			},
			go_btn: {
				type: 'button',
				category: 'State & controls',
				name: 'Prepare and go (does not start OBS)',
				style: { text: 'GO\\n$(ytmeta:go_state)', size, color: white, bgcolor: idle },
				// Options left at their defaults, as on the prepare key: which preset a new broadcast is
				// made from, and its privacy, are the operator's to choose. Starting OBS is not in here:
				// a module preset cannot carry another connection's action. The help shows how to add it.
				steps: [{ down: [{ actionId: 'prepare_and_go', options: {} }], up: [] }],
				feedbacks: [
					{ feedbackId: 'go_state', options: { which: 'working' }, style: { bgcolor: COMPANION_COLORS.busy, color: white } },
					{ feedbackId: 'go_state', options: { which: 'ready' }, style: { bgcolor: healthColor('ok'), color: white } },
					{ feedbackId: 'go_state', options: { which: 'refused' }, style: attention },
					{ feedbackId: 'go_state', options: { which: 'failed' }, style: attention },
					linkDownOverlay,
				],
			},
			busy_indicator: {
				type: 'button',
				category: 'State & controls',
				name: 'Busy indicator',
				// The active preset's label as the Arabic-safe image, lit blue while the app is working
				style: { text: '', size, color: white, bgcolor: idle },
				steps: [{ down: [], up: [] }],
				feedbacks: [
					{ feedbackId: 'slug_image', options: {} },
					{ feedbackId: 'busy', options: {}, style: { bgcolor: COMPANION_COLORS.busy, color: white } },
					linkDownOverlay,
				],
			},
		})
	}
}

/**
 * The same presets, each with `overlay` added as its last feedback.
 * @param {Record<string, any>} presets
 * @param {any} overlay
 */
function withOverlay(presets, overlay) {
	return Object.fromEntries(
		Object.entries(presets).map(([id, p]) => [id, { ...p, feedbacks: [...(p.feedbacks ?? []), overlay] }]),
	)
}

runEntrypoint(YtMiddlewareInstance, UpgradeScripts)
