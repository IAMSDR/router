"use client";

import Card from "@/shared/components/Card";
import { ACCENT_PRESETS, APPEARANCE_OPTIONS, DEFAULT_APPEARANCE } from "@/shared/constants/appearance";
import useThemeStore from "@/store/themeStore";

const OPTION_DETAILS = {
  light: { label: "Light", icon: "light_mode" },
  dark: { label: "Dark", icon: "dark_mode" },
  solid: { label: "Solid", icon: "dashboard" },
  glass: { label: "Glass", icon: "layers" },
  comfortable: { label: "Comfortable" },
  compact: { label: "Compact" },
  reduced: { label: "Reduced" },
  system: { label: "System" },
};

const SETTINGS = [
  { name: "theme", label: "Theme", description: "Light, dark, or your device setting" },
  { name: "surface", label: "Surface", description: "Solid panels or translucent glass" },
  { name: "density", label: "Density", description: "Spacing in navigation and panels" },
  { name: "motion", label: "Motion", description: "Follow your device or reduce effects" },
];

function AppearanceOption({ name, label, description, value, onChange }) {
  return (
    <div className="grid gap-3 border-b border-border-subtle py-4 sm:grid-cols-[minmax(8.5rem,1fr)_minmax(0,1.5fr)] sm:items-center">
      <div>
        <h3 id={`appearance-${name}`} className="text-sm font-semibold">{label}</h3>
        <p id={`appearance-${name}-description`} className="mt-1 text-xs text-text-muted">{description}</p>
      </div>
      <div
        role="radiogroup"
        aria-labelledby={`appearance-${name}`}
        aria-describedby={`appearance-${name}-description`}
        className="flex flex-wrap gap-1 rounded-brand border border-border bg-bg p-1"
      >
        {APPEARANCE_OPTIONS[name].map((option) => {
          const { label, icon } = OPTION_DETAILS[option];
          return (
            <label key={option} className="min-w-fit flex-1 cursor-pointer">
              <input
                type="radio"
                name={`appearance-${name}`}
                value={option}
                checked={option === value}
                onChange={() => onChange({ [name]: option })}
                className="peer sr-only"
              />
              <span className="flex min-h-9 items-center justify-center gap-1.5 rounded-brand border border-transparent px-2 text-xs font-medium text-text-muted transition-colors hover:text-text-main peer-checked:border-border peer-checked:bg-surface peer-checked:text-primary peer-focus-visible:outline-2 peer-focus-visible:outline-primary pointer-coarse:min-h-11">
                {icon && <span aria-hidden="true" className="material-symbols-outlined text-[16px]">{icon}</span>}
                {label}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

function AppearancePreview() {
  return (
    <aside className="min-w-0 border-t border-border bg-bg-alt p-4 sm:p-6 lg:border-t-0 lg:border-l">
      <h3 className="text-sm font-semibold">Live preview</h3>
      <p className="mt-1 text-xs text-text-muted">A sample of the routing dashboard</p>
      <div className="appearance-preview lg-stage mt-4 overflow-hidden rounded-brand-lg border border-border bg-bg" aria-hidden="true">
        <div className="flex items-center gap-2 border-b border-border bg-sidebar px-3 py-2.5">
          <span className="material-symbols-outlined text-[16px] text-primary">hub</span>
          <span className="text-xs font-semibold">9Router</span>
          <span className="ml-auto font-mono text-[11px] text-text-muted">/v1</span>
        </div>
        <div className="grid grid-cols-[minmax(5rem,0.8fr)_minmax(0,1.2fr)]">
          <div className="space-y-1 border-r border-border px-1.5 py-2">
            <div className="lg-nav-item lg-nav-active flex items-center gap-1.5 px-2 text-[11px] font-medium">
              <span className="material-symbols-outlined">dns</span>
              <span>Providers</span>
            </div>
            <div className="lg-nav-item flex items-center gap-1.5 px-2 text-[11px] font-medium text-text-muted">
              <span className="material-symbols-outlined">bar_chart</span>
              <span>Usage</span>
            </div>
          </div>
          <div className="p-2 sm:p-3">
            <div className="lg-glass rounded-brand p-2.5">
              <p className="text-xs font-semibold">Example route</p>
              <p className="mt-1 break-all font-mono text-[11px] text-text-muted">/v1/models</p>
              <span className="mt-3 inline-block rounded-(--radius-action) bg-primary px-2 py-1 text-[11px] font-semibold text-on-primary">Test route</span>
            </div>
          </div>
        </div>
      </div>
      <p className="mt-4 flex items-start gap-2 text-xs text-text-muted">
        <span aria-hidden="true" className="material-symbols-outlined text-[16px]">devices</span>
        Changes apply immediately and are saved in this browser
      </p>
    </aside>
  );
}

export default function AppearanceSettings() {
  const appearance = useThemeStore();
  const { accent, setAppearance, resetAppearance } = appearance;
  const canReset = Object.entries(DEFAULT_APPEARANCE).some(([key, value]) => appearance[key] !== value);
  const isCustomAccent = !ACCENT_PRESETS.some(({ value }) => value === accent);

  return (
    <Card padding="none" className="overflow-hidden">
      <section aria-labelledby="appearance-title">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 sm:px-6">
          <div>
            <h2 id="appearance-title" className="text-xl font-semibold">Appearance</h2>
            <p className="mt-1 text-sm text-text-muted">Personalize the dashboard</p>
          </div>
          <button
            type="button"
            onClick={resetAppearance}
            disabled={!canReset}
            className="inline-flex min-h-9 items-center gap-2 rounded-brand border border-border px-3 text-xs font-medium text-text-main transition-colors hover:bg-surface-2 disabled:opacity-50 disabled:hover:bg-transparent pointer-coarse:min-h-11"
          >
            <span aria-hidden="true" className="material-symbols-outlined text-[16px]">restart_alt</span>
            Reset defaults
          </button>
        </div>
        <div className="grid lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          <div className="px-4 sm:px-6">
            {SETTINGS.map((setting) => (
              <AppearanceOption
                key={setting.name}
                {...setting}
                value={appearance[setting.name]}
                onChange={setAppearance}
              />
            ))}
            <div className="grid gap-3 py-4 sm:grid-cols-[minmax(8.5rem,1fr)_minmax(0,1.5fr)] sm:items-center">
              <div>
                <h3 id="appearance-accent" className="text-sm font-semibold">Accent color</h3>
                <p className="mt-1 text-xs text-text-muted">Used for actions and selection</p>
              </div>
              <div role="group" aria-labelledby="appearance-accent" className="flex flex-wrap items-center gap-1.5">
                {ACCENT_PRESETS.map(({ label, value }) => (
                  <button
                    key={value}
                    type="button"
                    aria-label={label}
                    aria-pressed={accent === value}
                    title={label}
                    onClick={() => setAppearance({ accent: value })}
                    className="grid size-8 cursor-pointer place-items-center rounded-brand border border-border bg-surface hover:bg-surface-2 aria-pressed:border-primary aria-pressed:bg-selection pointer-coarse:size-11"
                  >
                    <span aria-hidden="true" className="size-4 rounded-full" style={{ backgroundColor: value }} />
                  </button>
                ))}
                <label data-selected={isCustomAccent} className="relative inline-flex min-h-8 cursor-pointer items-center gap-1.5 rounded-brand border border-border px-2 text-xs font-medium text-text-muted hover:bg-surface-2 focus-within:outline-2 focus-within:outline-primary data-[selected=true]:border-primary data-[selected=true]:bg-selection data-[selected=true]:text-primary pointer-coarse:min-h-11">
                  <span aria-hidden="true" className="size-3.5 rounded-full border border-current" style={{ backgroundColor: isCustomAccent ? accent : undefined }} />
                  <span>Custom</span>
                  <input
                    aria-label="Custom accent color"
                    title={accent}
                    type="color"
                    value={accent}
                    onChange={(event) => setAppearance({ accent: event.target.value })}
                    className="absolute inset-0 size-full cursor-pointer opacity-0"
                  />
                </label>
              </div>
            </div>
          </div>
          <AppearancePreview />
        </div>
      </section>
    </Card>
  );
}
