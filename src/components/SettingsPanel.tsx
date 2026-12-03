import type { FC } from "react";
import { Settings } from "lucide-react";
import { MAX_PALETTE_COLORS } from "../core/vectorDocument";
import {
  TurnPolicy,
  FillStrategy,
  TracingParams,
  DEFAULT_PARAMS,
} from "../utils/imageProcessor";
import ModalFrame from "./ModalFrame";
import Tooltip from "./Tooltip";

export interface SettingsPanelProps extends TracingParams {
  onParamChange: <K extends keyof TracingParams>(
    param: K,
    value: TracingParams[K],
  ) => void;
  onReset: () => void;
  onClose: () => void;
  onApply?: () => void;
  onApplyComplex?: () => void;
  isMobile?: boolean;
  isComplexMode?: boolean;
}

const TURN_POLICY_DESCRIPTIONS: Record<TurnPolicy, string> = {
  black: "Prefer to connect black areas",
  white: "Prefer to connect white areas",
  left: "Always turn left at ambiguities",
  right: "Always turn right at ambiguities",
  minority: "Prefer the minority color (recommended)",
  majority: "Prefer the majority color",
};

const FILL_STRATEGY_DESCRIPTIONS: Record<FillStrategy, string> = {
  dominant: "Most frequent colors (Wu variance-optimal boxes)",
  mean: "Colors spread across perceptual luminance bands",
  median: "Balanced tonal distribution across the palette",
  spread: "Colors evenly spaced by perceptual lightness",
};

const isParamsDirty = (params: TracingParams): boolean => {
  const keys = Object.keys(DEFAULT_PARAMS) as (keyof TracingParams)[];
  return keys.some((k) => params[k] !== DEFAULT_PARAMS[k]);
};

type ParameterOf<T> = {
  [K in keyof TracingParams]: TracingParams[K] extends T ? K : never;
}[keyof TracingParams];

const SettingsPanel: FC<SettingsPanelProps> = ({
  onParamChange,
  onReset,
  onClose,
  onApply,
  onApplyComplex,
  isMobile = false,
  isComplexMode = false,
  ...params
}) => {
  const { mode, turdSize } = params;
  const dirty = isParamsDirty(params);
  const grid = `grid ${isMobile ? "grid-cols-1 gap-4" : "sm:grid-cols-2 gap-6"}`;

  const renderSlider = (
    id: ParameterOf<number>,
    label: string,
    tooltip: string,
    min: number,
    max: number,
    step: number,
    format: (v: number) => string = String,
  ) => {
    const value = params[id];
    const progress = Math.max(
      0,
      Math.min(100, ((value - min) / (max - min)) * 100),
    );
    return (
      <div>
        <div className="flex items-center gap-1.5 mb-0.5">
          <label
            htmlFor={id}
            className="text-xs sm:text-sm font-medium text-gray-700"
          >
            {label}:{" "}
            <span className="font-mono text-blue-700">{format(value)}</span>
          </label>
          <Tooltip content={tooltip} />
        </div>
        <div className="relative">
          <div className="overflow-hidden h-2 rounded-full bg-gray-200 mb-1">
            <div
              style={{
                width: `${progress}%`,
              }}
              className="h-full bg-gradient-to-r from-blue-500 to-indigo-500 rounded-full transition-all"
            />
          </div>
          <input
            id={id}
            type="range"
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => {
              const number = e.target.valueAsNumber;
              onParamChange(id, step < 1 ? Number(number.toFixed(1)) : number);
            }}
            className="w-full h-2 bg-gray-200 rounded-full appearance-none cursor-pointer accent-blue-600 mt-2"
            aria-label={label}
          />
        </div>
      </div>
    );
  };

  const renderCheckbox = (
    id: ParameterOf<boolean>,
    label: string,
    tooltip: string,
  ) => (
    <div className="flex min-h-11 items-center gap-2">
      <input
        type="checkbox"
        id={id}
        checked={params[id]}
        onChange={(e) => onParamChange(id, e.target.checked)}
        className="h-5 w-5 text-blue-600 rounded border-gray-300 focus:ring-blue-500 flex-shrink-0"
      />
      <label
        htmlFor={id}
        className="min-h-11 flex-1 py-2 text-xs sm:text-sm text-gray-600 cursor-pointer flex items-center gap-1"
      >
        {label}
        <Tooltip content={tooltip} />
      </label>
    </div>
  );

  const renderChoices = <K extends "turnPolicy" | "fillStrategy">(
    key: K,
    prefix: string,
    descriptions: Record<TracingParams[K], string>,
  ) =>
    (Object.keys(descriptions) as TracingParams[K][]).map((option) => (
      <div key={option} className="flex items-start gap-2">
        <input
          type="radio"
          id={`${prefix}-${option}`}
          name={key}
          value={option}
          checked={params[key] === option}
          onChange={() => onParamChange(key, option)}
          className="h-4 w-4 text-blue-600 border-gray-300 focus:ring-blue-500 mt-0.5 flex-shrink-0"
        />
        <div>
          <label
            htmlFor={`${prefix}-${option}`}
            className="text-xs sm:text-sm text-gray-700 font-medium cursor-pointer"
          >
            {option.charAt(0).toUpperCase() + option.slice(1)}
          </label>
          <p className="text-xs text-gray-400 leading-tight">
            {descriptions[option]}
          </p>
        </div>
      </div>
    ));

  const colSpan = isMobile ? "" : "sm:col-span-2";

  return (
    <ModalFrame
      label="Tracing Options"
      onClose={onClose}
      overlayClassName="!bg-black/20 !p-2 sm:!p-4 overflow-y-auto"
      panelClassName="bg-white border border-gray-200 rounded-lg p-3 sm:p-6 shadow-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto"
    >
      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-3 mb-4">
        <h3 className="font-semibold text-base sm:text-lg flex items-center text-gray-800 gap-2">
          <Settings
            className={`${isMobile ? "w-4 h-4" : "w-5 h-5"} text-blue-600`}
          />
          Tracing Options
          {isComplexMode && (
            <span className="px-2 py-0.5 text-xs bg-blue-100 text-blue-700 rounded-full">
              Complex Mode
            </span>
          )}
          {dirty && (
            <span
              className="w-2 h-2 rounded-full bg-orange-400 inline-block"
              title="Settings differ from defaults"
              aria-label="Settings modified"
            />
          )}
        </h3>
        <div className="grid grid-cols-3 gap-2 sm:flex sm:w-auto w-full">
          {onApplyComplex && (
            <button
              onClick={onApplyComplex}
              className="min-h-11 sm:min-h-0 text-xs px-2 sm:px-3 py-1 sm:py-1.5 bg-blue-100 hover:bg-blue-200 text-blue-700 rounded transition-colors duration-200"
              aria-label="Apply complex image settings"
            >
              Complex Image
            </button>
          )}
          <button
            data-initial-focus
            onClick={onReset}
            className="min-h-11 sm:min-h-0 text-xs px-2 sm:px-3 py-1 sm:py-1.5 bg-gray-100 hover:bg-gray-200 rounded transition-colors duration-200"
            aria-label="Reset all settings to defaults"
          >
            Reset
          </button>
          <button
            onClick={onClose}
            className="min-h-11 sm:min-h-0 text-xs px-2 sm:px-3 py-1 sm:py-1.5 bg-gray-100 hover:bg-gray-200 rounded transition-colors duration-200"
            aria-label="Close settings panel"
          >
            Close
          </button>
        </div>
      </div>

      <fieldset className="mb-6">
        <legend className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
          Conversion Mode
        </legend>
        <div
          className="grid grid-cols-3 gap-2"
          role="radiogroup"
          aria-label="Conversion mode"
        >
          {(
            [
              ["bw", "B&W", "Filled Potrace contours"],
              ["color", "Color", "Disjoint palette regions"],
              ["centerline", "Centerline", "Open stroked paths"],
            ] as const
          ).map(([mode, label, description]) => {
            const selected = mode === params.mode;
            return (
              <button
                key={mode}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onParamChange("mode", mode)}
                className={`rounded-lg border px-3 py-3 text-left transition-colors ${selected ? "border-blue-500 bg-blue-50 text-blue-800" : "border-gray-200 hover:border-gray-300 text-gray-700"}`}
              >
                <span className="block text-sm font-semibold">{label}</span>
                <span className="block text-[11px] mt-0.5 text-gray-500">
                  {description}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {/* === B&W POTRACE SETTINGS === */}
      {mode === "bw" && (
        <div className="mb-6">
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
            B&amp;W / Potrace Settings
          </h4>
          <div className={grid}>
            {renderSlider(
              "turdSize",
              "Speckle Suppression",
              "Removes shapes with fewer than this many pixels. Higher = cleaner output, fewer small artifacts. Range: 1–100.",
              1,
              100,
              1,
            )}
            {renderSlider(
              "threshold",
              "Threshold",
              "Pixel brightness cutoff. Pixels darker than this value are treated as black. 128 = midpoint. Range: 0–255.",
              0,
              255,
              1,
            )}
            {renderSlider(
              "alphaMax",
              "Corner Sharpness",
              "Controls when a vertex is treated as a corner vs. a smooth curve. 0 = always sharp corners, 1.33 = always smooth. Range: 0.1–1.5.",
              0.1,
              1.5,
              0.1,
              (v) => v.toFixed(1),
            )}
            {renderSlider(
              "optTolerance",
              "Curve Tolerance",
              "Aggressiveness of Bezier curve optimization. Higher = fewer nodes with more deviation allowed. Range: 0.1–2.0.",
              0.1,
              2.0,
              0.1,
              (v) => v.toFixed(1),
            )}

            <div className={colSpan}>
              <div className="flex flex-col gap-2">
                <label className="block text-xs sm:text-sm font-medium text-gray-700">
                  B&amp;W Options
                </label>
                {renderCheckbox(
                  "optCurve",
                  "Bezier curve optimization",
                  "Use Bezier curves instead of straight line segments for smoother, more compact output. Disable for polygon-only output.",
                )}
                {renderCheckbox(
                  "blackOnWhite",
                  "Black on white",
                  "Assume foreground is dark on a light background. Disable to trace light shapes on a dark background.",
                )}
                {renderCheckbox(
                  "invert",
                  "Invert colors before tracing",
                  "Swap black and white before tracing. Useful for light-on-dark logos or inverted scans.",
                )}
                {renderCheckbox(
                  "highestQuality",
                  "Highest quality (slower)",
                  "Disables path optimization shortcuts for maximum path accuracy. Significantly slower on large images.",
                )}
              </div>
            </div>

            <div className={colSpan}>
              <div className="flex items-center gap-1.5 mb-2">
                <label className="block text-xs sm:text-sm font-medium text-gray-700">
                  Turn Policy
                </label>
                <Tooltip content="Controls how ambiguous boundary pixels (where black and white meet diagonally) are resolved during path construction." />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {renderChoices("turnPolicy", "turn", TURN_POLICY_DESCRIPTIONS)}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* === COLOR MODE === */}
      {mode === "color" && (
        <div className="mb-6">
          <div className="flex items-center gap-1.5 mb-3">
            <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
              Color Mode
            </h4>
            <Tooltip content="Builds a perceptual palette, assigns every pixel to one color label, and extracts shared grid boundaries as compound even-odd regions." />
          </div>
          <div className={grid}>
            {renderSlider(
              "colorSteps",
              "Palette size",
              "Maximum palette colors. Larger palettes retain more shades and take longer to trace.",
              2,
              MAX_PALETTE_COLORS,
              1,
            )}

            <div>
              <div className="flex items-center gap-1.5 mb-1">
                <label className="block text-xs sm:text-sm font-medium text-gray-700">
                  Fill Strategy
                </label>
                <Tooltip content="How the initial perceptual palette is derived before bounded OKLab refinement." />
              </div>
              <div className="grid grid-cols-1 gap-2 mt-1">
                {renderChoices(
                  "fillStrategy",
                  "fill",
                  FILL_STRATEGY_DESCRIPTIONS,
                )}
              </div>
            </div>
            <div className={colSpan}>
              {renderCheckbox(
                "colorCurveFit",
                "Fit bounded Bezier curves",
                "Smooth color boundaries with error-bounded Bezier fitting. Polygon boundaries are the sharper, faster default and usually produce smaller files.",
              )}
            </div>
          </div>
        </div>
      )}

      {/* === STROKE MODE === */}
      {mode === "centerline" && (
        <div className="mb-6">
          <div className="flex items-center gap-1.5 mb-3">
            <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider">
              Stroke / Centerline Mode
            </h4>
            <Tooltip content="Thins ink to one-pixel centerlines and traces connected strokes, junctions and closed loops. Best for line art, sketches and diagrams." />
          </div>
          <div className={grid}>
            {renderSlider(
              "strokeWidth",
              "Stroke Width",
              "Width in pixels of the output stroked paths. Applied uniformly to all centerline paths.",
              1,
              20,
              0.5,
              (v) => `${v}px`,
            )}
            {renderSlider(
              "threshold",
              "Threshold",
              "Pixel brightness cutoff used before skeleton thinning.",
              0,
              255,
              1,
            )}
            {renderSlider(
              "turdSize",
              "Speckle Suppression",
              "Removes weak isolated marks up to this size and weak short spurs. Strong ink and narrow tips are protected. Set to zero to disable cleanup.",
              0,
              Math.max(32, turdSize),
              1,
              (v) => `${v} px`,
            )}
            <div className={colSpan}>
              {renderCheckbox(
                "centerlineCurveFit",
                "Fit bounded Bezier curves",
                "Smooth centerline chains with error-bounded Bezier fitting. Straight segments preserve exact skeleton geometry by default.",
              )}
              {renderCheckbox(
                "normalizeScanLighting",
                "Recover faded scan lines",
                "Compensates for uneven lighting and can join short breaks backed by faint ink. Leave off for clean originals and solid artwork.",
              )}
              {renderCheckbox(
                "blackOnWhite",
                "Dark lines on light background",
                "Disable when tracing light linework on a dark background.",
              )}
              {renderCheckbox(
                "invert",
                "Invert before thinning",
                "Swap foreground and background classification.",
              )}
              {renderCheckbox(
                "highestQuality",
                "Highest quality (slower)",
                "Retains a higher-resolution working raster.",
              )}
            </div>
          </div>
        </div>
      )}

      {/* === SVG COLORS === */}
      {mode !== "color" && (
        <div className="mb-6">
          <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
            SVG Colors
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {(["color", "background"] as const).map((key) => {
              const isBackground = key === "background";
              const label = isBackground
                ? "Background color"
                : "Foreground color";
              const value = params[key];
              const transparent = value === "transparent";
              return (
                <div key={key}>
                  <div className="flex items-center gap-1.5 mb-1">
                    <label
                      htmlFor={`${key}-text`}
                      className="text-xs sm:text-sm text-gray-600"
                    >
                      {label}
                    </label>
                    <Tooltip
                      content={
                        isBackground
                          ? "The SVG background rectangle color. Use 'transparent' for no background fill (default). Set to a hex color like #ffffff for a solid white background."
                          : "The fill color applied to all traced paths in B&W mode."
                      }
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="color"
                      id={`${key}-swatch`}
                      value={transparent ? "#ffffff" : value}
                      onChange={(event) =>
                        onParamChange(key, event.target.value)
                      }
                      disabled={transparent}
                      aria-label={`${label} picker`}
                      className="h-8 w-8 border border-gray-300 rounded cursor-pointer flex-shrink-0"
                    />
                    <input
                      type="text"
                      id={`${key}-text`}
                      value={value}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (
                          /^#[0-9A-Fa-f]{6}$/.test(next) ||
                          (isBackground && next === "transparent")
                        )
                          onParamChange(key, next);
                      }}
                      maxLength={isBackground ? undefined : 7}
                      placeholder={
                        isBackground ? "transparent or #rrggbb" : "#000000"
                      }
                      aria-label={`${label} hex value${isBackground ? " or transparent" : ""}`}
                      className="flex-1 border border-gray-300 rounded px-2 text-xs sm:text-sm font-mono"
                    />
                  </div>
                  {isBackground && (
                    <p className="text-xs text-gray-400 mt-1">
                      Type 'transparent' or a hex value
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* === ADVANCED === */}
      <div className="mb-4">
        <h4 className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
          Advanced
        </h4>
        <div className={grid}>
          {renderSlider(
            "maxPaths",
            "Path Complexity Target",
            "Target for total contour complexity. Tiny adjacent color islands are merged without dropping opaque pixels. Disconnected artwork is preserved and reported if the target cannot be reached. Range: 100–10000.",
            100,
            10000,
            100,
            (v) => v.toLocaleString(),
          )}

          <div className="flex flex-col gap-3">
            {renderCheckbox(
              "svgoOptimize",
              "Optimize SVG",
              "Compacts SVG markup. In Color mode it preserves shared edges and exported coordinate precision.",
            )}
          </div>
        </div>
      </div>

      {onApply && (
        <div className="mt-4 sm:mt-6 pt-3 sm:pt-4 border-t border-gray-200">
          <button
            onClick={onApply}
            className="w-full bg-blue-600 hover:bg-blue-700 text-white px-3 sm:px-4 py-1.5 sm:py-2 rounded-md text-xs sm:text-sm transition-colors duration-200 font-medium"
            aria-label="Apply current settings and re-process image"
          >
            Apply Changes
          </button>
        </div>
      )}
    </ModalFrame>
  );
};

export default SettingsPanel;
