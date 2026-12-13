import { useEffect, useState, useCallback, useRef, useMemo } from 'react'
import { useSearchParams, useNavigate } from 'react-router-dom'
import { getToken, OID_META } from '../api/client'
import HelpButton from '../components/HelpButton'
import IpLink from '../components/IpLink'

// ── Time range ────────────────────────────────────────────────────────────────

const TIME_RANGES = [
  { value: '1h',     label: '1h' },
  { value: '6h',     label: '6h' },
  { value: '24h',    label: '24h' },
  { value: '7d',     label: '7d' },
  { value: '30d',    label: '30d' },
  { value: 'all',    label: 'All time' },
  { value: 'custom', label: 'Custom range…' },
] as const
type TimeRange = typeof TIME_RANGES[number]['value']

const TIME_RANGE_MS: Record<Exclude<TimeRange, 'all' | 'custom'>, number> = {
  '1h':  60 * 60 * 1000,
  '6h':  6 * 60 * 60 * 1000,
  '24h': 24 * 60 * 60 * 1000,
  '7d':  7 * 24 * 60 * 60 * 1000,
  '30d': 30 * 24 * 60 * 60 * 1000,
}

export interface TimeWindow {
  since?: string
  until?: string
}

// datetime-local values are local wall-clock time with no timezone info, so
// format from local (not UTC) date components — a plain toISOString() would
// shift the displayed clock time by the browser's UTC offset.
function toLocalInputValue(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
function todayStart(): string {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return toLocalInputValue(d)
}
function todayEnd(): string {
  const d = new Date()
  d.setHours(23, 59, 0, 0)
  return toLocalInputValue(d)
}
/** Never allow a future moment — clamp back to right now instead. */
function clampFuture(value: string): string {
  if (!value) return value
  const now = new Date()
  return new Date(value).getTime() > now.getTime() ? toLocalInputValue(now) : value
}

/**
 * Preset + custom date/time range picker. Owns its own preset/from/to UI state
 * and reports the resolved {since, until} ISO bounds up to the parent — as logs
 * or alert history grow, a preset alone won't always pinpoint the right window.
 *
 * Validation: neither side can be in the future (clamped back to now — both via
 * the inputs' own `max` and as a typed-input backstop), and "to" must be after
 * "from" (same-day-with-earlier-end-time counts as invalid too, since it's a
 * plain datetime comparison, not just a date comparison) — an invalid range
 * shows an inline error and does not get applied, leaving the last valid window.
 */
function TimeRangeControl({ onChange }: { onChange: (window: TimeWindow) => void }) {
  const [preset, setPreset]         = useState<TimeRange>('all')
  const [customFrom, setCustomFrom] = useState('')
  const [customTo, setCustomTo]     = useState('')
  const [rangeError, setRangeError] = useState('')

  const emit = (p: TimeRange, from: string, to: string) => {
    if (p === 'custom') {
      onChange({
        since: from ? new Date(from).toISOString() : undefined,
        until: to ? new Date(to).toISOString() : undefined,
      })
    } else if (p === 'all') {
      onChange({})
    } else {
      onChange({ since: new Date(Date.now() - TIME_RANGE_MS[p]).toISOString() })
    }
  }

  const applyCustom = (from: string, to: string) => {
    if (from && to && new Date(to).getTime() < new Date(from).getTime()) {
      setRangeError('End date/time must be after the start date/time.')
      return
    }
    setRangeError('')
    emit('custom', from, to)
  }

  const nowLocal = toLocalInputValue(new Date())

  return (
    <div className="flex items-center gap-1.5">
      <select
        value={preset}
        onChange={e => {
          const p = e.target.value as TimeRange
          setPreset(p)
          setRangeError('')
          if (p === 'custom') {
            // Default to today's full day (12:00 AM – 11:59 PM), clamped to
            // "now" since the end can't be in the future.
            const from = customFrom || todayStart()
            const to   = clampFuture(customTo || todayEnd())
            setCustomFrom(from)
            setCustomTo(to)
            applyCustom(from, to)
          } else {
            emit(p, customFrom, customTo)
          }
        }}
        className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-hidden focus:ring-1 focus:ring-blue-500"
      >
        {TIME_RANGES.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
      </select>
      {preset === 'custom' && (
        <>
          <input
            type="datetime-local"
            value={customFrom}
            max={nowLocal}
            onChange={e => {
              const v = clampFuture(e.target.value)
              setCustomFrom(v)
              applyCustom(v, customTo)
            }}
            className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-hidden focus:ring-1 focus:ring-blue-500"
          />
          <span className="text-xs text-gray-500">to</span>
          <input
            type="datetime-local"
            value={customTo}
            max={nowLocal}
            onChange={e => {
              const v = clampFuture(e.target.value)
              setCustomTo(v)
              applyCustom(customFrom, v)
            }}
            className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1 text-xs text-white focus:outline-hidden focus:ring-1 focus:ring-blue-500"
          />
          {rangeError && <span className="text-xs text-red-400">{rangeError}</span>}
        </>
      )}
    </div>
  )
}

// ── Interfaces ────────────────────────────────────────────────────────────────

interface AlertEvent {
  id: number
  severity: string
  message: string
  details: Record<string, unknown>
  fired_at: string
  acked_at: string | null
  resolved_at?: string | null
  rule_id: number
  rule_name: string
  rule_type: string
  acked_by: string | null
}

interface AlertRule {
  id: number
  name: string
  description: string
  rule_type: string
  conditions: Record<string, unknown>
  time_window_min: number
  severity: string
  channels: string[]
  cooldown_min: number
  enabled: boolean
  created_at: string
  updated_at: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function fmtTime(ts: string): string {
  // fired_at is stored as naive UTC (SQLite's datetime('now'), no 'Z'/offset) —
  // without forcing UTC interpretation here, the browser parses it as local
  // time and displays the raw UTC wall-clock numbers mislabeled as local,
  // which can shift the shown date across midnight relative to the true
  // local time (e.g. a late-UTC event from "yesterday evening" locally
  // shows as "today" instead).
  const utc = ts.includes('T') || ts.endsWith('Z') ? ts : ts.replace(' ', 'T') + 'Z'
  return new Date(utc).toLocaleString([], {
    month: 'short', day: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
}

const SEV_STYLES: Record<string, string> = {
  critical: 'bg-red-500/20 text-red-400 border border-red-500/40',
  warning:  'bg-yellow-500/20 text-yellow-400 border border-yellow-500/40',
  info:     'bg-blue-500/20 text-blue-400 border border-blue-500/40',
}

const TOPIC_STYLES: Record<string, string> = {
  Device:    'bg-sky-500/15 text-sky-400 border border-sky-500/30',
  Interface: 'bg-indigo-500/15 text-indigo-400 border border-indigo-500/30',
  Metric:    'bg-violet-500/15 text-violet-400 border border-violet-500/30',
  Trap:      'bg-orange-500/15 text-orange-400 border border-orange-500/30',
  Collector: 'bg-teal-500/15 text-teal-400 border border-teal-500/30',
  Threshold: 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30',
}

const CHANNELS_AVAILABLE = ['inapp', 'slack', 'email', 'pagerduty', 'webhook']

const RULE_TYPES: Array<{ value: string; label: string; group: string; hint: string }> = [
  // Device
  { value: 'device_down',           label: 'Device down',              group: 'Device',    hint: 'Fire when a polled device stops responding to SNMP' },
  { value: 'poll_failure',          label: 'Poll failure spike',        group: 'Device',    hint: 'Fire when poll errors for a device exceed a threshold' },
  { value: 'snmp_auth_failure',     label: 'Auth failure',              group: 'Device',    hint: 'Fire on repeated SNMP authentication failures from a device' },
  { value: 'device_unreachable',    label: 'Device poll gap',           group: 'Device',    hint: 'Fire when no SNMP data arrives for a device for N minutes' },
  // Interface
  { value: 'interface_down',        label: 'Interface down',            group: 'Interface', hint: 'Fire when ifOperStatus=0 for the entire eval window' },
  { value: 'interface_flap',        label: 'Interface flapping',        group: 'Interface', hint: 'Fire when an interface status changes more than N times in a window' },
  // Metric
  { value: 'metric_threshold',      label: 'Metric threshold',          group: 'Metric',    hint: 'Fire when an OID value or computed rate crosses a fixed threshold' },
  { value: 'metric_spike',          label: 'Metric spike',              group: 'Metric',    hint: 'Fire when a recent metric mean is N× above its baseline average' },
  { value: 'error_rate',            label: 'Error rate',                group: 'Metric',    hint: 'Fire when ifInErrors or ifOutErrors rate exceeds a threshold' },
  { value: 'discard_rate',          label: 'Discard rate',              group: 'Metric',    hint: 'Fire when ifInDiscards or ifOutDiscards rate exceeds a threshold' },
  { value: 'high_error_ratio',      label: 'High error ratio',          group: 'Metric',    hint: 'Fire when errors/packets ratio exceeds a threshold %' },
  { value: 'bandwidth_utilization', label: 'Bandwidth utilization',     group: 'Metric',    hint: 'Fire when interface utilization (rate/speed) exceeds a threshold %' },
  { value: 'speed_change',          label: 'Interface speed change',    group: 'Metric',    hint: 'Fire when ifSpeed changes by more than N%' },
  // Trap
  { value: 'unknown_trap_source',   label: 'Unknown trap source',       group: 'Trap',      hint: 'Fire when traps arrive from an unregistered device' },
  { value: 'trap_rate_spike',       label: 'Trap rate spike',           group: 'Trap',      hint: 'Fire when trap volume from a source spikes above a threshold' },
  { value: 'trap_oid_match',        label: 'Trap OID match',            group: 'Trap',      hint: 'Fire when a specific OID appears in a received trap' },
  { value: 'trap_received',         label: 'Specific trap received',    group: 'Trap',      hint: 'Fire when a trap matching an OID prefix is received' },
  // Collector
  { value: 'collector_gap',         label: 'Collector data gap',        group: 'Collector', hint: 'Fire when no polls arrive from a collector for N minutes' },
  // Threshold (legacy)
  { value: 'oid_threshold',         label: 'OID value threshold',       group: 'Threshold', hint: 'Fire when a polled OID value crosses a fixed threshold' },
  { value: 'oid_missing',           label: 'OID missing',               group: 'Threshold', hint: 'Fire when an expected OID disappears from poll results' },
]

function ruleGroup(rule_type: string): string {
  return RULE_TYPES.find(r => r.value === rule_type)?.group ?? 'Other'
}

const RULE_DEFAULTS: Record<string, { name: string; description: string }> = {
  device_down:           { name: 'Device unreachable',       description: 'Alert when a polled device stops responding to SNMP requests' },
  poll_failure:          { name: 'Poll failure spike',        description: 'Alert when SNMP poll errors for a device exceed a threshold' },
  snmp_auth_failure:     { name: 'SNMP auth failure',        description: 'Alert when a device repeatedly fails SNMP authentication' },
  device_unreachable:    { name: 'Device poll gap',          description: 'Alert when no SNMP data arrives for a device within the silence window' },
  interface_down:        { name: 'Interface down',           description: 'Alert when ifOperStatus is down for the entire evaluation window' },
  interface_flap:        { name: 'Interface flapping',       description: 'Alert when an interface changes state more than N times in a window' },
  metric_threshold:      { name: 'Metric threshold',         description: 'Alert when an OID value or computed rate crosses a threshold' },
  metric_spike:          { name: 'Metric spike',             description: 'Alert when a recent metric mean is significantly above its baseline' },
  error_rate:            { name: 'Error rate',               description: 'Alert when interface error rate exceeds a threshold' },
  discard_rate:          { name: 'Discard rate',             description: 'Alert when interface discard rate exceeds a threshold' },
  high_error_ratio:      { name: 'High error ratio',         description: 'Alert when errors as a percentage of packets exceeds a threshold' },
  bandwidth_utilization: { name: 'Bandwidth utilization',    description: 'Alert when interface utilization exceeds a threshold percentage' },
  speed_change:          { name: 'Interface speed change',   description: 'Alert when ifSpeed changes significantly' },
  unknown_trap_source:   { name: 'Unknown trap source',      description: 'Alert when trap traffic arrives from an unregistered device' },
  trap_rate_spike:       { name: 'Trap rate spike',          description: 'Alert when trap volume from a source spikes above a threshold' },
  trap_oid_match:        { name: 'Trap OID match',           description: 'Alert when a specific OID appears in a received trap' },
  trap_received:         { name: 'Specific trap received',   description: 'Alert when a trap matching an OID prefix is received' },
  collector_gap:         { name: 'Collector data gap',       description: 'Alert when no polls arrive from a collector within the silence window' },
  oid_threshold:         { name: 'OID value threshold',      description: 'Alert when a polled OID value crosses a fixed threshold' },
  oid_missing:           { name: 'OID missing from poll',    description: 'Alert when an expected OID disappears from poll results' },
}

// ── Conditions builder ────────────────────────────────────────────────────────

type Cond = Record<string, unknown>

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-xs text-gray-400 mb-1">{label}</label>
      {children}
      {hint && <p className="text-xs text-gray-600 mt-0.5">{hint}</p>}
    </div>
  )
}

function TextInput({ value, onChange, placeholder, type = 'text' }: {
  value: string; onChange: (v: string) => void; placeholder?: string; type?: string
}) {
  return (
    <input
      type={type}
      value={value}
      onChange={e => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
    />
  )
}

function SelectInput({ value, onChange, options }: {
  value: string; onChange: (v: string) => void
  options: Array<{ value: string; label: string }>
}) {
  return (
    <select
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
    >
      {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}

const OPERATOR_OPTS = [
  { value: 'gt',  label: '> greater than' },
  { value: 'gte', label: '≥ at least' },
  { value: 'lt',  label: '< less than' },
  { value: 'lte', label: '≤ at most' },
]

function ConditionsBuilder({ ruleType, conds, onChange }: {
  ruleType: string
  conds: Cond
  onChange: (c: Cond) => void
}) {
  const set = (key: string, val: unknown) => onChange({ ...conds, [key]: val })
  const g = (key: string, def: unknown) => (conds[key] !== undefined ? conds[key] : def)

  if (ruleType === 'device_down') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Silence threshold (minutes)" hint="Alert if a device sends no poll responses for this long">
          <TextInput type="number" value={String(g('silence_minutes', 10))} onChange={v => set('silence_minutes', parseInt(v) || 10)} />
        </Field>
        <Field label="Device IP (optional)" hint="Leave blank to monitor all polled devices">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'poll_failure') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Failure threshold (count)" hint="Alert when this many consecutive poll errors occur">
          <TextInput type="number" value={String(g('threshold_count', 3))} onChange={v => set('threshold_count', parseInt(v) || 3)} />
        </Field>
        <Field label="Device IP (optional)" hint="Leave blank to monitor all polled devices">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'snmp_auth_failure') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Failure threshold (count)" hint="Alert after this many auth failures in the eval window">
          <TextInput type="number" value={String(g('threshold_count', 5))} onChange={v => set('threshold_count', parseInt(v) || 5)} />
        </Field>
        <Field label="Device IP (optional)" hint="Leave blank to monitor all devices">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'unknown_trap_source') {
    return (
      <p className="text-xs text-gray-500 italic">No conditions — fires whenever a trap arrives from an unregistered device.</p>
    )
  }

  if (ruleType === 'trap_rate_spike') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Max traps per minute" hint="Alert when trap rate from a source exceeds this">
          <TextInput type="number" value={String(g('threshold_per_minute', 60))} onChange={v => set('threshold_per_minute', parseInt(v) || 60)} />
        </Field>
        <Field label="Source IP (optional)" hint="Leave blank to check total trap rate across all sources">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'trap_oid_match') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="OID to match" hint="Alert when this OID appears in a received trap">
          <TextInput value={String(g('oid', ''))} onChange={v => set('oid', v)} placeholder="e.g. 1.3.6.1.6.3.1.1.5.3" />
        </Field>
        <Field label="Source IP (optional)" hint="Leave blank to match traps from any source">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'oid_threshold') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="OID" hint="The polled OID to evaluate">
          <TextInput value={String(g('oid', ''))} onChange={v => set('oid', v)} placeholder="e.g. 1.3.6.1.2.1.2.2.1.10.1" />
        </Field>
        <Field label="Operator">
          <SelectInput value={String(g('operator', 'gt'))} onChange={v => set('operator', v)} options={OPERATOR_OPTS} />
        </Field>
        <Field label="Threshold value" hint="Numeric value to compare the OID reading against">
          <TextInput type="number" value={String(g('value', 0))} onChange={v => set('value', parseFloat(v) || 0)} />
        </Field>
        <Field label="Device IP (optional)" hint="Leave blank to check this OID across all devices">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'oid_missing') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="OID" hint="Alert when this OID stops appearing in poll results">
          <TextInput value={String(g('oid', ''))} onChange={v => set('oid', v)} placeholder="e.g. 1.3.6.1.2.1.1.1.0" />
        </Field>
        <Field label="Device IP (optional)" hint="Leave blank to monitor across all devices">
          <TextInput value={String(g('device_ip', ''))} onChange={v => set('device_ip', v)} placeholder="e.g. 192.168.1.1" />
        </Field>
      </div>
    )
  }

  // ── New SNMP metric rule types ────────────────────────────────────────────

  const OID_OPTS = Object.entries(OID_META).map(([k, v]) => ({ value: k, label: v.label }))
  const DIR_OPTS = [{ value: 'both', label: 'Both (in + out)' }, { value: 'in', label: 'In only' }, { value: 'out', label: 'Out only' }]
  const OP_OPTS  = [{ value: '>', label: '> greater than' }, { value: '>=', label: '≥ at least' }, { value: '<', label: '< less than' }, { value: '<=', label: '≤ at most' }]

  if (ruleType === 'device_unreachable') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Silence threshold (minutes)" hint="Alert when no polls arrive for a device for this long">
          <TextInput type="number" value={String(g('silence_minutes', 15))} onChange={v => set('silence_minutes', parseInt(v) || 15)} />
        </Field>
        <Field label="Device ID (optional)" hint="Leave blank to monitor all devices">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'interface_down') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Device ID (optional)" hint="Leave blank to monitor all devices">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'interface_flap') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Flap threshold (# of state changes)" hint="Alert when status changes this many times in the eval window">
          <TextInput type="number" value={String(g('flap_threshold', 3))} onChange={v => set('flap_threshold', parseInt(v) || 3)} />
        </Field>
        <Field label="Device ID (optional)" hint="Leave blank to monitor all devices">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'metric_threshold') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="OID / Metric">
          <SelectInput value={String(g('oid_label', 'ifInOctets'))} onChange={v => set('oid_label', v)} options={OID_OPTS} />
        </Field>
        <Field label="Operator">
          <SelectInput value={String(g('operator', '>'))} onChange={v => set('operator', v)} options={OP_OPTS} />
        </Field>
        <Field label="Threshold value" hint="Raw value or rate (bytes/s if Use Rate is enabled)">
          <TextInput type="number" value={String(g('threshold', 0))} onChange={v => set('threshold', parseFloat(v) || 0)} />
        </Field>
        <Field label="Use rate (for counter OIDs)" hint="Compute bytes/s from delta before comparing">
          <SelectInput
            value={String(g('use_rate', false))}
            onChange={v => set('use_rate', v === 'true')}
            options={[{ value: 'false', label: 'Raw value (gauge OIDs)' }, { value: 'true', label: 'Rate (bytes/s — counter OIDs)' }]}
          />
        </Field>
        <Field label="Device ID (optional)" hint="Leave blank to check all devices">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'metric_spike') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="OID / Metric">
          <SelectInput value={String(g('oid_label', 'ifInOctets'))} onChange={v => set('oid_label', v)} options={OID_OPTS} />
        </Field>
        <Field label="Spike factor" hint="Alert when recent mean is this many times above baseline (e.g. 3 = 3×)">
          <TextInput type="number" value={String(g('spike_factor', 3))} onChange={v => set('spike_factor', parseFloat(v) || 3)} />
        </Field>
        <Field label="Recent window (minutes)" hint="'Recent' period to compare against baseline">
          <TextInput type="number" value={String(g('recent_min', 5))} onChange={v => set('recent_min', parseInt(v) || 5)} />
        </Field>
        <Field label="Baseline window (minutes)" hint="Longer window used as the baseline average">
          <TextInput type="number" value={String(g('baseline_min', 60))} onChange={v => set('baseline_min', parseInt(v) || 60)} />
        </Field>
        <Field label="Device ID (optional)">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'error_rate') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Direction">
          <SelectInput value={String(g('direction', 'both'))} onChange={v => set('direction', v)} options={DIR_OPTS} />
        </Field>
        <Field label="Threshold (errors/sec)">
          <TextInput type="number" value={String(g('threshold', 1))} onChange={v => set('threshold', parseFloat(v) || 1)} />
        </Field>
        <Field label="Device ID (optional)">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'discard_rate') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Direction">
          <SelectInput value={String(g('direction', 'both'))} onChange={v => set('direction', v)} options={DIR_OPTS} />
        </Field>
        <Field label="Threshold (discards/sec)">
          <TextInput type="number" value={String(g('threshold', 1))} onChange={v => set('threshold', parseFloat(v) || 1)} />
        </Field>
        <Field label="Device ID (optional)">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'high_error_ratio') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Direction">
          <SelectInput value={String(g('direction', 'both'))} onChange={v => set('direction', v)} options={DIR_OPTS} />
        </Field>
        <Field label="Threshold (%)" hint="Alert when errors exceed this % of total packets">
          <TextInput type="number" value={String(g('threshold', 1))} onChange={v => set('threshold', parseFloat(v) || 1)} />
        </Field>
        <Field label="Device ID (optional)">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'bandwidth_utilization') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Direction">
          <SelectInput value={String(g('direction', 'both'))} onChange={v => set('direction', v)} options={DIR_OPTS} />
        </Field>
        <Field label="Threshold (%)" hint="Alert when interface utilization exceeds this % of ifSpeed">
          <TextInput type="number" value={String(g('threshold', 80))} onChange={v => set('threshold', parseFloat(v) || 80)} />
        </Field>
        <Field label="Device ID (optional)">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'speed_change') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Minimum change (%)" hint="Alert when ifSpeed changes by more than this percent">
          <TextInput type="number" value={String(g('delta_pct', 10))} onChange={v => set('delta_pct', parseFloat(v) || 10)} />
        </Field>
        <Field label="Device ID (optional)">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'trap_received') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Trap OID prefix" hint="Match traps whose OID starts with this value (empty = any trap)">
          <TextInput value={String(g('trap_oid_prefix', ''))} onChange={v => set('trap_oid_prefix', v)} placeholder="e.g. 1.3.6.1.6.3.1.1.5" />
        </Field>
        <Field label="Device ID (optional)" hint="Leave blank to match traps from any device">
          <TextInput type="number" value={String(g('device_id', ''))} onChange={v => set('device_id', v ? parseInt(v) : undefined)} placeholder="Device ID" />
        </Field>
      </div>
    )
  }

  if (ruleType === 'collector_gap') {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Silence threshold (minutes)" hint="Alert when no polls arrive from the collector for this long">
          <TextInput type="number" value={String(g('silence_minutes', 15))} onChange={v => set('silence_minutes', parseInt(v) || 15)} />
        </Field>
        <Field label="Collector ID (optional)" hint="Leave blank to monitor all collectors">
          <TextInput type="number" value={String(g('collector_id', ''))} onChange={v => set('collector_id', v ? parseInt(v) : undefined)} placeholder="Collector ID" />
        </Field>
      </div>
    )
  }

  return null
}

// ── Alert details panel ───────────────────────────────────────────────────────
type DetailMap = Record<string, unknown>

function fmtVal(v: unknown): string {
  if (typeof v === 'number') return v > 999 ? v.toLocaleString() : String(v)
  return String(v)
}

function MiniTable({ title, headers, rows }: {
  title: string
  headers: string[]
  rows: (string | number | React.ReactNode)[][]
}) {
  if (!rows.length) return null
  return (
    <div>
      <p className="text-xs text-gray-500 mb-1.5 uppercase tracking-wide">{title}</p>
      <div className="f-tbl-scroll">
        <table className="w-full text-xs border-collapse">
          <thead>
            <tr className="text-gray-500">
              {headers.map((h, i) => (
                <th key={i} className={`pb-1 font-normal ${i === headers.length - 1 ? 'text-right' : 'text-left'}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} className="border-t border-gray-800/70">
                {row.map((cell, ci) => (
                  <td key={ci} className={`py-1 ${ci === row.length - 1 ? 'text-right text-gray-200' : 'text-gray-200 font-mono'}`}>
                    {typeof cell === 'string' || typeof cell === 'number' ? (typeof cell === 'string' ? cell : cell.toLocaleString()) : cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function DetailsPanel({ details }: { details: DetailMap }) {
  const TABLE_KEYS = new Set(['top_sources', 'failed_oids', 'sample_traps'])
  const CHIP_KEYS  = ['device_ip', 'source_ip', 'oid']
  const META_SKIP  = new Set([...CHIP_KEYS, ...TABLE_KEYS])

  const chips: [string, string, string][] = []
  CHIP_KEYS.forEach(k => {
    const v = details[k] as string | undefined
    if (v) {
      const label = k === 'device_ip' ? 'Device' : k === 'source_ip' ? 'Source' : 'OID'
      chips.push([k, label, v])
    }
  })

  const kvs = Object.entries(details).filter(([k]) => !META_SKIP.has(k))
  const topSources  = details.top_sources  as Array<{ ip: string; count: number }> | undefined
  const failedOids  = details.failed_oids  as Array<{ oid: string; error: string }> | undefined
  const sampleTraps = details.sample_traps as Array<{ source_ip: string; oid: string }> | undefined

  return (
    <div className="mt-3 space-y-3">
      {chips.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {chips.map(([k, label, v]) => (
            <span key={k} className="text-xs bg-blue-500/15 text-blue-300 border border-blue-500/25 px-2.5 py-0.5 rounded-full">
              <span className="text-blue-500/70 mr-1">{label}</span>
              {k === 'device_ip' || k === 'source_ip' ? <IpLink ip={v} className="text-blue-300" /> : v}
            </span>
          ))}
        </div>
      )}
      {kvs.length > 0 && (
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {kvs.map(([k, v]) => (
            <span key={k} className="text-xs">
              <span className="text-gray-500">{k.replace(/_/g, ' ')}: </span>
              <span className="text-gray-200 font-medium">{fmtVal(v)}</span>
            </span>
          ))}
        </div>
      )}
      <MiniTable
        title="Top sources"
        headers={['Source IP', 'Count']}
        rows={(topSources || []).map(s => [<IpLink ip={s.ip} />, s.count])}
      />
      <MiniTable
        title="Failed OIDs"
        headers={['OID', 'Error']}
        rows={(failedOids || []).map(f => [f.oid, f.error])}
      />
      <MiniTable
        title="Sample traps"
        headers={['Source IP', 'OID']}
        rows={(sampleTraps || []).map(t => [<IpLink ip={t.source_ip} />, t.oid])}
      />
    </div>
  )
}

// ── Investigate URL builder ───────────────────────────────────────────────────

const TRAP_RULE_TYPES = new Set(['unknown_trap_source', 'trap_rate_spike', 'trap_oid_match', 'trap_received'])

function buildInvestigateUrl(event: AlertEvent): string {
  const d = event.details as Record<string, any>
  const windowMin: number = typeof d.window_min === 'number' ? d.window_min : 30

  // Collector-scoped alerts have no device to drill into — go to the
  // Collectors tab in Settings and highlight the specific one.
  if (event.rule_type === 'collector_gap' && d.collector_id) {
    return `/settings?tab=collectors&highlight=${d.collector_id}`
  }

  // Trap-related alerts have no dedicated trap explorer in this app yet —
  // the Dashboard's recent-traps widget is the closest available view.
  if (TRAP_RULE_TYPES.has(event.rule_type)) {
    return '/'
  }

  // Device / interface / metric / threshold rules all carry a device_id.
  if (d.device_id) {
    const since = windowMin <= 60 ? '1h' : windowMin <= 360 ? '6h' : windowMin <= 1440 ? '24h' : '7d'
    return `/metrics?view=device&device=${d.device_id}&since=${since}`
  }

  return '/metrics'
}

// ── Alert event card ──────────────────────────────────────────────────────────
function EventCard({ event, onAck }: { event: AlertEvent; onAck: (id: number) => void }) {
  const navigate = useNavigate()
  const [expanded, setExpanded] = useState(false)
  const isAcked    = Boolean(event.acked_at)
  const isResolved = Boolean(event.resolved_at) && !isAcked
  const hasDetails = Object.keys(event.details).length > 0

  return (
    <div className={`bg-gray-900 border rounded-xl p-4 transition-opacity ${
      isAcked ? 'opacity-40 border-gray-800' : isResolved ? 'opacity-70 border-gray-700' : 'border-gray-700'
    }`}>
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full font-medium capitalize ${SEV_STYLES[event.severity] ?? SEV_STYLES.info}`}>
            {event.severity}
          </span>
          {isResolved && (
            <span className="shrink-0 text-xs px-2 py-0.5 rounded-full font-medium bg-green-500/20 text-green-400 border border-green-500/40">
              auto-resolved
            </span>
          )}
          <div className="min-w-0">
            <p className="text-sm font-medium text-white truncate">{event.rule_name}</p>
            <p className="text-sm text-white mt-0.5">{event.message}</p>
            {isResolved && event.resolved_at && (
              <p className="text-xs text-green-500/70 mt-0.5">Resolved {fmtTime(event.resolved_at)}</p>
            )}
          </div>
        </div>
        <div className="shrink-0 flex items-center gap-2">
          <span className="text-xs text-white">{fmtTime(event.fired_at)}</span>
          <button
            onClick={() => navigate(buildInvestigateUrl(event))}
            className="text-xs bg-gray-800 hover:bg-gray-700 text-blue-400 hover:text-blue-300 border border-blue-500/40 rounded px-2.5 py-1 transition-colors"
            title="Jump to the relevant device, collector, or dashboard view"
          >
            Investigate ↗
          </button>
          {!isAcked && (
            <button
              onClick={() => onAck(event.id)}
              className="text-xs bg-gray-800 hover:bg-gray-700 text-white border border-gray-700 rounded px-2.5 py-1 transition-colors"
            >
              Ack
            </button>
          )}
          {isAcked && <span className="text-xs text-green-500">✓ Acked</span>}
        </div>
      </div>

      {hasDetails && (
        <div className="mt-2">
          <button
            onClick={() => setExpanded(e => !e)}
            className="text-xs text-gray-500 hover:text-gray-300 transition-colors"
          >
            {expanded ? '▾ Hide details' : '▸ Show details'}
          </button>
          {expanded && (
            <div className="mt-1 bg-gray-800/50 border border-gray-700/50 rounded-lg px-3 py-2">
              <DetailsPanel details={event.details as DetailMap} />
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Custom rule type selector ─────────────────────────────────────────────────
function RuleTypeSelect({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  const selected = RULE_TYPES.find(r => r.value === value)
  const groups = RULE_TYPES.reduce<Record<string, typeof RULE_TYPES>>((acc, rt) => {
    ;(acc[rt.group] = acc[rt.group] || []).push(rt)
    return acc
  }, {})

  const TOPIC_BADGE: Record<string, string> = {
    Device:    'text-sky-400',
    Trap:      'text-orange-400',
    Threshold: 'text-emerald-400',
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white text-left flex items-center justify-between focus:outline-hidden focus:ring-2 focus:ring-blue-500"
      >
        <span>{selected?.label ?? 'Select type…'}</span>
        <span className="text-gray-500 ml-2">{open ? '▲' : '▼'}</span>
      </button>

      {open && (
        <div className="absolute z-50 mt-1 w-full bg-gray-800 border border-gray-700 rounded-lg shadow-lg overflow-hidden max-h-80 overflow-y-auto">
          {Object.entries(groups).map(([grp, types]) => (
            <div key={grp}>
              <p className={`px-3 pt-2.5 pb-1 text-xs font-semibold uppercase tracking-wider ${TOPIC_BADGE[grp] ?? 'text-gray-400'}`}>
                {grp}
              </p>
              {types.map(rt => (
                <button
                  key={rt.value}
                  type="button"
                  onClick={() => { onChange(rt.value); setOpen(false) }}
                  className={`w-full text-left px-3 py-2 hover:bg-gray-700 transition-colors ${rt.value === value ? 'bg-gray-700/60' : ''}`}
                >
                  <p className="text-sm text-white">{rt.label}</p>
                  <p className="text-xs text-gray-400 mt-0.5">{rt.hint}</p>
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Rule form ─────────────────────────────────────────────────────────────────
interface RuleFormData {
  name: string; description: string; enabled: boolean; rule_type: string
  severity: string; channels: string[]; cooldown_min: string; time_window_min: string
  conditions: Cond
}

const EMPTY_RULE: RuleFormData = {
  name:        RULE_DEFAULTS['device_down']?.name ?? '',
  description: RULE_DEFAULTS['device_down']?.description ?? '',
  enabled: true, rule_type: 'device_down',
  severity: 'warning', channels: ['inapp'], cooldown_min: '30', time_window_min: '5',
  conditions: {},
}

function fromRule(r: AlertRule): RuleFormData {
  return {
    name: r.name, description: r.description, enabled: r.enabled,
    rule_type: r.rule_type, severity: r.severity,
    channels: r.channels, cooldown_min: String(r.cooldown_min),
    time_window_min: String(r.time_window_min ?? 5),
    conditions: (r.conditions as Cond) ?? {},
  }
}

function RuleForm({
  initial, onSave, onCancel, saving,
}: {
  initial: RuleFormData
  onSave: (data: RuleFormData) => Promise<void>
  onCancel: () => void
  saving: boolean
}) {
  const [form, setForm] = useState<RuleFormData>(initial)
  const set = <K extends keyof RuleFormData>(k: K, v: RuleFormData[K]) =>
    setForm(f => ({ ...f, [k]: v }))

  const setRuleType = (t: string) => setForm(f => {
    const prevDefault = RULE_DEFAULTS[f.rule_type]
    const newDefault  = RULE_DEFAULTS[t] ?? { name: '', description: '' }
    const nameIsDefault = !f.name.trim()        || f.name        === prevDefault?.name
    const descIsDefault = !f.description.trim() || f.description === prevDefault?.description
    return {
      ...f,
      rule_type:   t,
      conditions:  {},
      name:        nameIsDefault ? newDefault.name : f.name,
      description: descIsDefault ? newDefault.description : f.description,
    }
  })

  const toggleChannel = (ch: string) => {
    set('channels', form.channels.includes(ch)
      ? form.channels.filter(c => c !== ch)
      : [...form.channels, ch])
  }

  const hasConditions = !['unknown_trap_source'].includes(form.rule_type)

  return (
    <div className="bg-gray-900 border border-blue-500/30 rounded-xl p-5 space-y-5">
      <h3 className="text-sm font-semibold text-white">{initial.name ? 'Edit rule' : 'New alert rule'}</h3>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="sm:col-span-2">
          <label className="block text-xs text-gray-400 mb-1">Rule type</label>
          <RuleTypeSelect value={form.rule_type} onChange={setRuleType} />
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs text-gray-400 mb-1">Rule name</label>
          <input
            value={form.name}
            onChange={e => set('name', e.target.value)}
            placeholder="My alert rule"
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="sm:col-span-2">
          <label className="block text-xs text-gray-400 mb-1">Description (optional)</label>
          <input
            value={form.description}
            onChange={e => set('description', e.target.value)}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">Severity</label>
          <select
            value={form.severity}
            onChange={e => set('severity', e.target.value)}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          >
            <option value="info">Info</option>
            <option value="warning">Warning</option>
            <option value="critical">Critical</option>
          </select>
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">Cooldown (minutes)</label>
          <input
            type="number" min="1" max="1440"
            value={form.cooldown_min}
            onChange={e => set('cooldown_min', e.target.value)}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">Eval window (minutes)</label>
          <input
            type="number" min="1" max="1440"
            value={form.time_window_min}
            onChange={e => set('time_window_min', e.target.value)}
            className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white focus:outline-hidden focus:ring-2 focus:ring-blue-500"
          />
        </div>
      </div>

      {hasConditions && (
        <div>
          <p className="text-xs font-medium text-gray-400 mb-3 uppercase tracking-wide">Conditions</p>
          <div className="bg-gray-800/50 border border-gray-700/60 rounded-lg p-4">
            <ConditionsBuilder
              ruleType={form.rule_type}
              conds={form.conditions}
              onChange={c => set('conditions', c)}
            />
          </div>
        </div>
      )}

      <div>
        <label className="block text-xs text-gray-400 mb-2">Notification channels</label>
        <div className="flex flex-wrap gap-2">
          {CHANNELS_AVAILABLE.map(ch => {
            const active = form.channels.includes(ch)
            return (
              <button
                key={ch}
                type="button"
                onClick={() => toggleChannel(ch)}
                className={`text-xs px-3 py-1.5 rounded-lg border transition-colors capitalize ${
                  active
                    ? 'bg-blue-600/30 border-blue-500 text-blue-300'
                    : 'bg-gray-800 border-gray-700 text-white hover:border-gray-500'
                }`}
              >
                {ch}
              </button>
            )
          })}
        </div>
      </div>

      <div className="flex items-center gap-3 pt-1">
        <button
          onClick={() => onSave(form)}
          disabled={saving || !form.name.trim()}
          className="bg-blue-600 hover:bg-blue-500 disabled:opacity-50 text-white text-sm font-medium rounded-lg px-5 py-2 transition-colors"
        >
          {saving ? 'Saving…' : 'Save rule'}
        </button>
        <button
          onClick={onCancel}
          className="text-white hover:text-white text-sm border border-gray-700 rounded-lg px-4 py-2 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

// ── Pagination ────────────────────────────────────────────────────────────────

const PAGE_SIZE_OPTIONS = [25, 50, 75, 100]

/**
 * Page-number bar: shows every page when there are 5 or fewer, otherwise
 * pages 1-5, an ellipsis, then the last page — plus prev/next buttons.
 */
function Pagination({ page, totalPages, onChange }: { page: number; totalPages: number; onChange: (p: number) => void }) {
  if (totalPages <= 1) return null
  // The visible block of 5 slides with the current page — e.g. Next from
  // page 5 moves to page 6 and the block updates to show 6-10, not a fixed
  // 1-5. Same in reverse for Prev.
  const blockStart = Math.floor((page - 1) / 5) * 5 + 1
  const blockEnd   = Math.min(blockStart + 4, totalPages)
  const pages = Array.from({ length: blockEnd - blockStart + 1 }, (_, i) => blockStart + i)
  const btn = (p: number) => [
    'text-xs min-w-7 px-2 py-1 rounded-lg border transition-colors',
    p === page
      ? 'bg-blue-600/30 border-blue-500 text-blue-200'
      : 'bg-gray-800 border-gray-700 text-gray-400 hover:text-white',
  ].join(' ')
  return (
    <div className="flex items-center gap-1.5">
      <button
        onClick={() => onChange(Math.max(1, page - 1))}
        disabled={page === 1}
        className="text-xs px-2.5 py-1 rounded-lg border border-gray-700 bg-gray-800 text-gray-300 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        ← Prev
      </button>
      {blockStart > 1 && (
        <>
          <button onClick={() => onChange(1)} className={btn(1)}>1</button>
          <span className="px-1 text-gray-500 text-xs">..</span>
        </>
      )}
      {pages.map(p => <button key={p} onClick={() => onChange(p)} className={btn(p)}>{p}</button>)}
      {blockEnd < totalPages && (
        <>
          <span className="px-1 text-gray-500 text-xs">..</span>
          <button onClick={() => onChange(totalPages)} className={btn(totalPages)}>{totalPages}</button>
        </>
      )}
      <button
        onClick={() => onChange(Math.min(totalPages, page + 1))}
        disabled={page === totalPages}
        className="text-xs px-2.5 py-1 rounded-lg border border-gray-700 bg-gray-800 text-gray-300 hover:text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
      >
        Next →
      </button>
    </div>
  )
}

// ── Main page ─────────────────────────────────────────────────────────────────
type Tab = 'active' | 'history' | 'rules'

export default function Alerts() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [tab, setTab]               = useState<Tab>('active')
  const [events, setEvents]         = useState<AlertEvent[]>([])
  const [history, setHistory]       = useState<AlertEvent[]>([])
  const [rules, setRules]           = useState<AlertRule[]>([])
  const [loading, setLoading]       = useState(false)
  const [editRule, setEditRule]     = useState<AlertRule | null>(null)
  const [addingRule, setAddingRule] = useState(false)
  const [newRuleInitial, setNewRuleInitial] = useState<typeof EMPTY_RULE>(EMPTY_RULE)
  const [saving, setSaving]         = useState(false)
  const [error, setError]           = useState('')
  const [eventsFilter, setEventsFilter]         = useState('')
  const [eventsSevFilter, setEventsSevFilter]   = useState('')
  const [eventsWindow, setEventsWindow]         = useState<TimeWindow>({})
  const [historyFilter, setHistoryFilter]       = useState('')
  const [historySevFilter, setHistorySevFilter] = useState('')
  const [historyWindow, setHistoryWindow]       = useState<TimeWindow>({})
  const [eventsPage, setEventsPage]             = useState(1)
  const [historyPage, setHistoryPage]           = useState(1)
  const [eventsPageSize, setEventsPageSize]     = useState(25)
  const [historyPageSize, setHistoryPageSize]   = useState(25)
  const [rulesFilter, setRulesFilter]           = useState('')
  const [rulesTopicFilter, setRulesTopicFilter] = useState('')
  const [rulesSortKey, setRulesSortKey]         = useState<keyof AlertRule | 'topic' | null>(null)
  const [rulesSortDir, setRulesSortDir]         = useState<'asc' | 'desc'>('asc')
  const [rulesExporting, setRulesExporting]     = useState(false)
  const [rulesImportResult, setRulesImportResult] = useState<{ created: number; skipped: number; errors: string[] } | null>(null)
  const rulesImportFileRef = useRef<HTMLInputElement>(null)

  const authHeaders = useCallback(() => ({
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${getToken() ?? ''}`,
  }), [])

  const toggleRulesSort = (key: keyof AlertRule | 'topic') => {
    if (rulesSortKey === key) setRulesSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setRulesSortKey(key); setRulesSortDir('asc') }
  }

  const loadEvents = useCallback(async () => {
    setLoading(true)
    try {
      const headers = authHeaders()
      const windowParams = (w: TimeWindow) => {
        const p = new URLSearchParams()
        if (w.since) p.set('since', w.since)
        if (w.until) p.set('until', w.until)
        const s = p.toString()
        return s ? `&${s}` : ''
      }
      const activeUrl = `/api/alerts/events?acked=false&limit=200${windowParams(eventsWindow)}`
      const ackedUrl  = `/api/alerts/events?acked=true&limit=200${windowParams(historyWindow)}`
      const [activeRes, ackedRes] = await Promise.all([
        fetch(activeUrl, { headers }),
        fetch(ackedUrl, { headers }),
      ])
      if (activeRes.ok) setEvents(await activeRes.json())
      if (ackedRes.ok)  setHistory(await ackedRes.json())
    } finally {
      setLoading(false)
    }
  }, [authHeaders, eventsWindow, historyWindow])

  const loadRules = useCallback(async () => {
    const res = await fetch('/api/alerts/rules', { headers: authHeaders() })
    if (res.ok) setRules(await res.json())
  }, [authHeaders])

  useEffect(() => {
    loadEvents()
    loadRules()
  }, [loadEvents, loadRules])

  // Handle ?new=<rule_type>&device_id=<id> URL params from Metrics / Dashboard
  useEffect(() => {
    const newType  = searchParams.get('new')
    const deviceId = searchParams.get('device_id')
    const devName  = searchParams.get('device_name')
    if (!newType) return
    const defaults = RULE_DEFAULTS[newType]
    const initial: typeof EMPTY_RULE = {
      ...EMPTY_RULE,
      rule_type:   newType,
      name:        defaults?.name ?? '',
      description: defaults?.description ?? '',
      conditions:  deviceId ? { device_id: parseInt(deviceId, 10) } : {},
    }
    if (devName && defaults) {
      initial.name = `${defaults.name} — ${devName}`
    }
    setNewRuleInitial(initial)
    setAddingRule(true)
    setTab('rules')
    // Clear the params so re-visiting the page doesn't re-open the form
    setSearchParams({}, { replace: true })
  }, [])  // eslint-disable-line react-hooks/exhaustive-deps

  const handleAck = async (id: number) => {
    await fetch(`/api/alerts/events/${id}/ack`, { method: 'POST', headers: authHeaders() })
    await loadEvents()
  }

  const handleAckAll = async () => {
    await fetch('/api/alerts/events/ack-all', { method: 'POST', headers: authHeaders() })
    await loadEvents()
  }

  const filteredEvents = useMemo(() => events.filter(e =>
    (!eventsSevFilter || e.severity === eventsSevFilter) &&
    (!eventsFilter || e.rule_name.toLowerCase().includes(eventsFilter.toLowerCase()) || e.message.toLowerCase().includes(eventsFilter.toLowerCase()))
  ), [events, eventsSevFilter, eventsFilter])
  const eventsTotalPages = Math.max(1, Math.ceil(filteredEvents.length / eventsPageSize))
  const eventsPageClamped = Math.min(eventsPage, eventsTotalPages)
  const pagedEvents = filteredEvents.slice((eventsPageClamped - 1) * eventsPageSize, eventsPageClamped * eventsPageSize)

  const filteredHistory = useMemo(() => history.filter(e =>
    (!historySevFilter || e.severity === historySevFilter) &&
    (!historyFilter || e.rule_name.toLowerCase().includes(historyFilter.toLowerCase()) || e.message.toLowerCase().includes(historyFilter.toLowerCase()))
  ), [history, historySevFilter, historyFilter])
  const historyTotalPages = Math.max(1, Math.ceil(filteredHistory.length / historyPageSize))
  const historyPageClamped = Math.min(historyPage, historyTotalPages)
  const pagedHistory = filteredHistory.slice((historyPageClamped - 1) * historyPageSize, historyPageClamped * historyPageSize)

  const changeEventsPageSize = (size: number) => { setEventsPageSize(size); setEventsPage(1) }
  const changeHistoryPageSize = (size: number) => { setHistoryPageSize(size); setHistoryPage(1) }

  const handleToggle = async (rule: AlertRule) => {
    setRules(rs => rs.map(r => r.id === rule.id ? { ...r, enabled: !r.enabled } : r))
    try {
      const res = await fetch(`/api/alerts/rules/${rule.id}/toggle`, {
        method: 'POST',
        headers: authHeaders(),
      })
      if (!res.ok) throw new Error()
    } catch {
      setRules(rs => rs.map(r => r.id === rule.id ? { ...r, enabled: rule.enabled } : r))
    }
  }

  const handleDeleteRule = async (id: number) => {
    if (!confirm('Delete this alert rule? All associated alert events will also be deleted.')) return
    const res = await fetch(`/api/alerts/rules/${id}`, { method: 'DELETE', headers: authHeaders() })
    if (!res.ok) {
      const msg = await res.text().catch(() => res.statusText)
      setError(`Failed to delete rule: ${msg}`)
      return
    }
    await loadRules()
  }

  const handleDownloadRulesTemplate = () => {
    const rows = [
      ['name', 'description', 'rule_type', 'conditions', 'time_window_min', 'severity', 'channels', 'cooldown_min', 'enabled'],
      ['High CPU — Core-SW-01', 'Fires when CPU exceeds 80%', 'metric_threshold', '{"device_id": 7, "oid": "hrProcessorLoad", "operator": ">", "value": 80}', '5', 'warning', 'inapp,email', '30', 'true'],
    ]
    const csv = rows.map(r => r.map(v => `"${v.replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'pktsnmp-alert-rules-template.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  const handleExportRules = async () => {
    setRulesExporting(true)
    try {
      const res = await fetch('/api/alerts/rules/export', { headers: authHeaders() })
      if (!res.ok) throw new Error(`Export failed: ${res.status}`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url; a.download = 'pktsnmp-alert-rules.csv'; a.click()
      URL.revokeObjectURL(url)
    } catch (e: any) { setError(e.message) }
    finally { setRulesExporting(false) }
  }

  const handleImportRulesFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    try {
      const formData = new FormData()
      formData.append('file', file)
      const headers: Record<string, string> = { 'Authorization': `Bearer ${getToken() ?? ''}` }
      const res = await fetch('/api/alerts/rules/import-csv', { method: 'POST', headers, body: formData })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ detail: res.statusText }))
        throw new Error(err.detail || res.statusText)
      }
      const result = await res.json()
      setRulesImportResult(result)
      if (result.created > 0) await loadRules()
    } catch (e: any) { setError(e.message) }
  }

  const handleSaveRule = async (form: RuleFormData) => {
    setSaving(true)
    setError('')
    try {
      const body = {
        name: form.name, description: form.description, enabled: form.enabled,
        rule_type: form.rule_type,
        conditions: form.conditions,
        time_window_min: parseInt(form.time_window_min) || 5,
        severity: form.severity, channels: form.channels,
        cooldown_min: parseInt(form.cooldown_min) || 30,
      }
      let res: Response
      if (editRule) {
        res = await fetch(`/api/alerts/rules/${editRule.id}`, {
          method: 'PUT', headers: authHeaders(), body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${res.status}`)
        setEditRule(null)
      } else {
        res = await fetch('/api/alerts/rules', {
          method: 'POST', headers: authHeaders(), body: JSON.stringify(body),
        })
        if (!res.ok) throw new Error(`${res.status}`)
        setAddingRule(false)
      }
      await loadRules()
    } catch (e) {
      setError(`Failed to save rule (${e})`)
    } finally {
      setSaving(false)
    }
  }

  const unackedCount = events.filter(e => !e.resolved_at).length

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-white">Alerts</h1>
            <HelpButton title="Alerts — How It Works">
              <p>Rule types span five groups: <span className="text-gray-300 font-medium">Device</span> (down, poll failures, auth failures, poll gaps), <span className="text-gray-300 font-medium">Interface</span> (down, flapping), <span className="text-gray-300 font-medium">Metric</span> (threshold, spike, error/discard rate, bandwidth utilization, speed change), <span className="text-gray-300 font-medium">Trap</span> (unknown source, rate spike, OID match), and <span className="text-gray-300 font-medium">Collector</span>/Threshold (data gap, OID value threshold).</p>
              <p><span className="text-gray-300 font-medium">Investigate</span> routes contextually by rule type — device/interface/metric alerts jump into Metrics pre-filtered to that device and time window, collector alerts jump to Collectors with that collector highlighted, and trap alerts (no dedicated trap explorer yet) land on the Dashboard's recent-traps view.</p>
              <p>Auto-resolve means an open alert closes itself the next time its rule evaluates and the condition no longer holds — no need to manually clear it.</p>
              <p>Rules can be bulk-provisioned via CSV — Export CSV to snapshot current rules, download the template for the expected columns, then Import CSV to create many at once.</p>
            </HelpButton>
          </div>
          <p className="text-sm text-white mt-0.5">
            {(() => {
              const active   = events.filter(e => !e.resolved_at).length
              const resolved = events.filter(e => e.resolved_at).length
              if (active > 0)
                return `${active} active alert${active !== 1 ? 's' : ''}${resolved > 0 ? `, ${resolved} auto-resolved` : ''}`
              if (resolved > 0)
                return `${resolved} auto-resolved alert${resolved !== 1 ? 's' : ''} — all conditions cleared`
              return 'No active alerts'
            })()}
          </p>
        </div>
        {tab === 'active' && events.length > 0 && (
          <button
            onClick={handleAckAll}
            className="text-sm border border-gray-700 hover:border-gray-500 text-white rounded-lg px-4 py-2 transition-colors"
          >
            Ack all
          </button>
        )}
        {tab === 'rules' && !addingRule && !editRule && (
          <div className="flex items-center gap-2">
            <button onClick={handleExportRules} disabled={rulesExporting}
              className="px-3 py-2 text-sm bg-gray-700 hover:bg-gray-600 text-white rounded-lg transition-colors disabled:opacity-50">
              {rulesExporting ? 'Exporting…' : '↓ Export CSV'}
            </button>
            <div className="flex items-center gap-1">
              <button onClick={() => rulesImportFileRef.current?.click()}
                className="px-3 py-2 text-sm bg-gray-700 hover:bg-gray-600 text-white rounded-lg transition-colors rounded-r-none border-r border-gray-600">
                ↑ Import CSV
              </button>
              <button onClick={handleDownloadRulesTemplate} title="Download CSV template"
                className="px-2 py-2 text-sm bg-gray-700 hover:bg-gray-600 text-gray-400 hover:text-white rounded-lg transition-colors rounded-l-none"
                aria-label="Download template">
                template
              </button>
            </div>
            <input ref={rulesImportFileRef} type="file" accept=".csv" className="hidden" onChange={handleImportRulesFile} />
            <button
              onClick={() => setAddingRule(true)}
              className="bg-blue-600 hover:bg-blue-500 text-white text-sm font-medium rounded-lg px-4 py-2 transition-colors"
            >
              + New rule
            </button>
          </div>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-900 border border-gray-800 rounded-xl p-1 w-fit">
        {(['active', 'history', 'rules'] as Tab[]).map(t => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`text-sm px-4 py-1.5 rounded-lg transition-colors capitalize ${
              tab === t ? 'bg-gray-700 text-white' : 'text-white hover:text-white'
            }`}
          >
            {t}
            {t === 'active' && unackedCount > 0 && (
              <span className="ml-1.5 bg-red-500 text-white text-xs rounded-full px-1.5 py-0.5">
                {unackedCount}
              </span>
            )}
          </button>
        ))}
      </div>

      {/* Active events */}
      {tab === 'active' && (
        <div className="space-y-3">
          {/* Filter bar */}
          <div className="flex items-center gap-3 flex-wrap">
            <input
              value={eventsFilter}
              onChange={e => { setEventsFilter(e.target.value); setEventsPage(1) }}
              placeholder="Filter by rule name or message…"
              className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white placeholder-gray-600 w-56 focus:outline-hidden focus:ring-1 focus:ring-blue-500"
            />
            {eventsFilter && <button onClick={() => { setEventsFilter(''); setEventsPage(1) }} className="text-xs text-white hover:text-white">✕</button>}
            <select
              value={eventsSevFilter}
              onChange={e => { setEventsSevFilter(e.target.value); setEventsPage(1) }}
              className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-hidden focus:ring-1 focus:ring-blue-500"
            >
              <option value="">All severities</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
            {eventsSevFilter && <button onClick={() => { setEventsSevFilter(''); setEventsPage(1) }} className="text-xs text-white hover:text-white">✕</button>}
            <TimeRangeControl onChange={w => { setEventsWindow(w); setEventsPage(1) }} />
            {(eventsFilter || eventsSevFilter) && (
              <span className="text-xs text-white ml-auto">
                {filteredEvents.length} result{filteredEvents.length !== 1 ? 's' : ''}
              </span>
            )}
          </div>
          {loading && <p className="text-sm text-white">Loading…</p>}
          {!loading && events.length === 0 && (
            <div className="flex flex-col items-center justify-center h-32 text-white">
              <p className="text-2xl mb-2">✓</p>
              <p className="text-sm">No unacknowledged alerts</p>
            </div>
          )}
          {!loading && events.length > 0 && filteredEvents.length === 0 && (
            <p className="text-sm text-white text-center py-8">No alerts match this filter</p>
          )}
          {filteredEvents.length > 0 && (
            <div className="flex items-center justify-center gap-6">
              <Pagination page={eventsPageClamped} totalPages={eventsTotalPages} onChange={setEventsPage} />
              <div className="flex items-center gap-2">
                <label htmlFor="active-alerts-per-page" className="text-xs text-gray-400">Alerts per page:</label>
                <select
                  id="active-alerts-per-page"
                  value={eventsPageSize}
                  onChange={e => changeEventsPageSize(Number(e.target.value))}
                  className="text-sm bg-gray-800 border border-gray-700 text-white rounded-lg px-2 py-1 focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                >
                  {PAGE_SIZE_OPTIONS.map(size => (
                    <option key={size} value={size}>{size}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {pagedEvents.map(e => <EventCard key={e.id} event={e} onAck={handleAck} />)}
          {filteredEvents.length > 0 && (
            <div className="flex items-center justify-between text-xs text-gray-500 pt-1">
              <span>
                Showing {((eventsPageClamped - 1) * eventsPageSize + 1).toLocaleString()}–{((eventsPageClamped - 1) * eventsPageSize + pagedEvents.length).toLocaleString()} of {filteredEvents.length.toLocaleString()} alerts
              </span>
              <Pagination page={eventsPageClamped} totalPages={eventsTotalPages} onChange={setEventsPage} />
            </div>
          )}
        </div>
      )}

      {/* History */}
      {tab === 'history' && (
        <div className="space-y-3">
          {/* Filter bar */}
          <div className="flex items-center gap-3 flex-wrap">
            <input
              value={historyFilter}
              onChange={e => { setHistoryFilter(e.target.value); setHistoryPage(1) }}
              placeholder="Filter by rule name or message…"
              className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white placeholder-gray-600 w-56 focus:outline-hidden focus:ring-1 focus:ring-blue-500"
            />
            {historyFilter && <button onClick={() => { setHistoryFilter(''); setHistoryPage(1) }} className="text-xs text-white hover:text-white">✕</button>}
            <select
              value={historySevFilter}
              onChange={e => { setHistorySevFilter(e.target.value); setHistoryPage(1) }}
              className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-hidden focus:ring-1 focus:ring-blue-500"
            >
              <option value="">All severities</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
              <option value="info">Info</option>
            </select>
            {historySevFilter && <button onClick={() => { setHistorySevFilter(''); setHistoryPage(1) }} className="text-xs text-white hover:text-white">✕</button>}
            <TimeRangeControl onChange={w => { setHistoryWindow(w); setHistoryPage(1) }} />
            {(historyFilter || historySevFilter) && (
              <span className="text-xs text-white ml-auto">
                {filteredHistory.length} result{filteredHistory.length !== 1 ? 's' : ''}
              </span>
            )}
          </div>
          {history.length === 0 && !loading && (
            <div className="flex flex-col items-center justify-center h-32 text-white">
              <p className="text-sm">No alert history</p>
            </div>
          )}
          {history.length > 0 && filteredHistory.length === 0 && (
            <p className="text-sm text-white text-center py-8">No alerts match this filter</p>
          )}
          {filteredHistory.length > 0 && (
            <div className="flex items-center justify-center gap-6">
              <Pagination page={historyPageClamped} totalPages={historyTotalPages} onChange={setHistoryPage} />
              <div className="flex items-center gap-2">
                <label htmlFor="history-alerts-per-page" className="text-xs text-gray-400">Alerts per page:</label>
                <select
                  id="history-alerts-per-page"
                  value={historyPageSize}
                  onChange={e => changeHistoryPageSize(Number(e.target.value))}
                  className="text-sm bg-gray-800 border border-gray-700 text-white rounded-lg px-2 py-1 focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                >
                  {PAGE_SIZE_OPTIONS.map(size => (
                    <option key={size} value={size}>{size}</option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {pagedHistory.map(e => <EventCard key={e.id} event={e} onAck={handleAck} />)}
          {filteredHistory.length > 0 && (
            <div className="flex items-center justify-between text-xs text-gray-500 pt-1">
              <span>
                Showing {((historyPageClamped - 1) * historyPageSize + 1).toLocaleString()}–{((historyPageClamped - 1) * historyPageSize + pagedHistory.length).toLocaleString()} of {filteredHistory.length.toLocaleString()} alerts
              </span>
              <Pagination page={historyPageClamped} totalPages={historyTotalPages} onChange={setHistoryPage} />
            </div>
          )}
        </div>
      )}

      {/* Rules */}
      {tab === 'rules' && (
        <div className="space-y-4">
          {addingRule && (
            <RuleForm
              initial={newRuleInitial}
              onSave={handleSaveRule}
              onCancel={() => setAddingRule(false)}
              saving={saving}
            />
          )}
          {editRule && (
            <RuleForm
              initial={fromRule(editRule)}
              onSave={handleSaveRule}
              onCancel={() => setEditRule(null)}
              saving={saving}
            />
          )}
          {error && <p className="text-sm text-red-400">{error}</p>}

          {(() => {
            const displayedRules = rules
              .filter(r => {
                if (rulesTopicFilter && ruleGroup(r.rule_type) !== rulesTopicFilter) return false
                if (!rulesFilter) return true
                const q = rulesFilter.toLowerCase()
                return r.name.toLowerCase().includes(q) ||
                  r.rule_type.toLowerCase().includes(q) ||
                  r.severity.toLowerCase().includes(q)
              })
              .sort((a, b) => {
                if (!rulesSortKey) return 0
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const av = rulesSortKey === 'topic' ? ruleGroup(a.rule_type) : a[rulesSortKey] as any
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const bv = rulesSortKey === 'topic' ? ruleGroup(b.rule_type) : b[rulesSortKey] as any
                if (typeof av === 'number') return rulesSortDir === 'asc' ? av - bv : bv - av
                return rulesSortDir === 'asc'
                  ? String(av ?? '').localeCompare(String(bv ?? ''))
                  : String(bv ?? '').localeCompare(String(av ?? ''))
              })

            const RULE_COLS: Array<{ label: string; key: keyof AlertRule | 'topic' | null }> = [
              { label: 'Enabled',  key: null },
              { label: 'Rule',     key: 'name' },
              { label: 'Group',    key: 'topic' },
              { label: 'Type',     key: 'rule_type' },
              { label: 'Severity', key: 'severity' },
              { label: 'Channels', key: null },
              { label: 'Cooldown', key: 'cooldown_min' },
              { label: '',         key: null },
            ]

            return (
              <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
                <div className="px-4 py-2.5 border-b border-gray-800 flex items-center gap-3 flex-wrap">
                  <input
                    value={rulesFilter}
                    onChange={e => setRulesFilter(e.target.value)}
                    placeholder="Filter by name, type, severity…"
                    className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white placeholder-gray-600 w-52 focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                  />
                  {rulesFilter && <button onClick={() => setRulesFilter('')} className="text-xs text-white hover:text-white">✕</button>}
                  <select
                    value={rulesTopicFilter}
                    onChange={e => setRulesTopicFilter(e.target.value)}
                    className="bg-gray-800 border border-gray-700 rounded-lg px-2.5 py-1 text-xs text-white focus:outline-hidden focus:ring-1 focus:ring-blue-500"
                  >
                    <option value="">All groups</option>
                    <option value="Device">Device</option>
                    <option value="Trap">Trap</option>
                    <option value="Threshold">Threshold</option>
                  </select>
                  {rulesTopicFilter && (
                    <button onClick={() => setRulesTopicFilter('')} className="text-xs text-white hover:text-white">✕</button>
                  )}
                  <span className="text-xs text-white ml-auto">{displayedRules.length} rule{displayedRules.length !== 1 ? 's' : ''}</span>
                </div>
                <div className="f-tbl-scroll">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-800">
                        {RULE_COLS.map(col => (
                          <th
                            key={col.label}
                            onClick={() => col.key && toggleRulesSort(col.key)}
                            className={`px-4 py-3 text-left text-xs font-medium select-none
                              ${col.key ? `cursor-pointer ${rulesSortKey === col.key ? 'text-blue-400' : 'text-white hover:text-gray-200'}` : 'text-white'}`}
                          >
                            {col.label}
                            {rulesSortKey === col.key && col.key && <span className="ml-1">{rulesSortDir === 'asc' ? '↑' : '↓'}</span>}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800/50">
                      {displayedRules.map(rule => (
                        <tr key={rule.id} className="hover:bg-gray-800/30 transition-colors">
                          <td className="px-4 py-3">
                            <button
                              onClick={() => handleToggle(rule)}
                              className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${
                                rule.enabled ? 'bg-blue-600' : 'bg-gray-700'
                              }`}
                            >
                              <span className={`inline-block h-3 w-3 rounded-full bg-white transition-transform ${
                                rule.enabled ? 'translate-x-5' : 'translate-x-1'
                              }`} />
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-white">{rule.name}</p>
                            {rule.description && (
                              <p className="text-xs text-white mt-0.5">{rule.description}</p>
                            )}
                          </td>
                          <td className="px-4 py-3">
                            {(() => {
                              const grp = ruleGroup(rule.rule_type)
                              return (
                                <span className={`text-xs px-2 py-0.5 rounded-full ${TOPIC_STYLES[grp] ?? 'bg-gray-800 text-gray-400'}`}>
                                  {grp}
                                </span>
                              )
                            })()}
                          </td>
                          <td className="px-4 py-3 text-white text-xs">
                            <span className="bg-gray-800 px-2 py-0.5 rounded">{rule.rule_type}</span>
                          </td>
                          <td className="px-4 py-3">
                            <span className={`text-xs px-2 py-0.5 rounded-full capitalize ${SEV_STYLES[rule.severity] ?? SEV_STYLES.info}`}>
                              {rule.severity}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-xs text-white">{rule.channels.join(', ')}</td>
                          <td className="px-4 py-3">
                            {(() => {
                              const grp = ruleGroup(rule.rule_type)
                              return (
                                <span className={`text-xs px-2 py-0.5 rounded-full ${TOPIC_STYLES[grp] ?? 'bg-gray-800 text-gray-400'}`}>
                                  {rule.cooldown_min}m
                                </span>
                              )
                            })()}
                          </td>
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              <button
                                onClick={() => { setEditRule(rule); setAddingRule(false) }}
                                className="text-xs text-white hover:text-blue-400 transition-colors"
                              >
                                Edit
                              </button>
                              <button
                                onClick={() => handleDeleteRule(rule.id)}
                                className="text-xs text-white hover:text-red-400 transition-colors"
                              >
                                Delete
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {displayedRules.length === 0 && (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-sm text-white">
                            {rulesFilter ? 'No rules match this filter' : 'No alert rules yet — click "+ New rule" to add one'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )
          })()}
        </div>
      )}

      {rulesImportResult && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50 py-8 px-4" onClick={() => setRulesImportResult(null)}>
          <div className="bg-gray-900 border border-gray-700 rounded-xl p-6 max-w-lg w-full" onClick={e => e.stopPropagation()}>
            <h3 className="text-lg font-semibold text-white mb-3">Import complete</h3>
            <div className="space-y-1 mb-4">
              <p className="text-sm text-green-400">✓ {rulesImportResult.created} rule{rulesImportResult.created !== 1 ? 's' : ''} created</p>
              {rulesImportResult.skipped > 0 && (
                <p className="text-sm text-yellow-400">⚠ {rulesImportResult.skipped} row{rulesImportResult.skipped !== 1 ? 's' : ''} skipped</p>
              )}
            </div>
            {rulesImportResult.errors.length > 0 && (
              <div className="bg-gray-800 rounded-lg px-3 py-2 max-h-36 overflow-y-auto mb-4">
                {rulesImportResult.errors.map((e, i) => (
                  <p key={i} className="text-xs text-red-400 font-mono">{e}</p>
                ))}
              </div>
            )}
            <div className="bg-gray-800/60 rounded-lg px-3 py-2 mb-4">
              <p className="text-xs font-medium text-gray-400 mb-1">CSV columns (header row required)</p>
              <p className="text-xs font-mono text-gray-500 break-all">
                name, description, rule_type, conditions, time_window_min, severity, channels, cooldown_min, enabled
              </p>
              <p className="text-xs text-gray-600 mt-1">
                conditions: a JSON object string — shape depends on rule_type. channels: comma-separated (e.g. inapp,slack).
              </p>
            </div>
            <div className="flex items-center justify-between">
              <button onClick={handleDownloadRulesTemplate} className="text-xs text-blue-400 hover:text-blue-300 transition-colors">
                ↓ Download template
              </button>
              <button onClick={() => setRulesImportResult(null)} className="px-4 py-2 text-sm bg-blue-600 hover:bg-blue-500 text-white rounded-lg">
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
