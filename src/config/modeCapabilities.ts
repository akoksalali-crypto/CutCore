import type { LayerConfig, MachineMode, MachineSettings } from "../types";

export interface ModeCapabilities {
  mode: MachineMode;
  modeLabelTr: string;
  modeLabelEn: string;
  isDirectPlotterProtocol: boolean;
  plotterProtocolLabel: string | null;

  // Tools & Modals
  laserTools: boolean;
  laserImageProcessing: boolean;
  laserFire: boolean;
  laserModeWarning: boolean;
  airAssistAndConstantPower: boolean;
  powerPercentControl: boolean;
  cncCamTools: boolean;
  wcsFixtures: boolean;
  zAxisControl: boolean;
  pcbImport: boolean;
  vinylProduction: boolean;
  stickerContours: boolean;
  vinylQuickTools: boolean;
  drawbotArt: boolean;
  grblDirectControls: boolean;
  gcodeExport: boolean;
  cameraCalibration: boolean;
  rotaryBadge: boolean;
  printCutLaserBadge: boolean;

  // Mode-specific labels (TR)
  jobSectionTitleTr: string;
  layerMetricHeaderTr: string;
  liveOutputLabelTr: string;
  powerOverrideLabelTr: string;
  showSpindleOrPowerOverride: boolean;
}

const MODE_LABELS_TR: Record<MachineMode, string> = {
  laser: "Lazer",
  cnc: "CNC",
  vinyl_plotter: "Vinil",
  drawbot: "Drawbot",
};

const MODE_LABELS_EN: Record<MachineMode, string> = {
  laser: "Laser",
  cnc: "CNC",
  vinyl_plotter: "Vinyl",
  drawbot: "Drawbot",
};

const JOB_SECTION_TITLES_TR: Record<MachineMode, string> = {
  laser: "İş / Lazer Gönderimi",
  cnc: "İş / CNC Gönderimi",
  vinyl_plotter: "İş / Plotter Gönderimi",
  drawbot: "İş / Drawbot Gönderimi",
};

const LAYER_METRIC_HEADERS_TR: Record<MachineMode, string> = {
  laser: "Hız / Güç",
  cnc: "İlerleme / Z",
  vinyl_plotter: "Hız / Kuvvet",
  drawbot: "Hız / Geçiş",
};

const LIVE_OUTPUT_LABELS_TR: Record<MachineMode, string> = {
  laser: "Anlık Lazer",
  cnc: "Anlık Spindle",
  vinyl_plotter: "Anlık Çıktı",
  drawbot: "Anlık Servo",
};

const POWER_OVERRIDE_LABELS_TR: Record<MachineMode, string> = {
  laser: "Güç Çarpanı (Power Override)",
  cnc: "Devir Çarpanı (Spindle Override)",
  vinyl_plotter: "Çıktı Çarpanı",
  drawbot: "Servo Çarpanı",
};

export function resolveModeCapabilities(settings: MachineSettings): ModeCapabilities {
  const mode: MachineMode = settings.machineMode ?? "vinyl_plotter";
  const vinylMech = settings.vinyl?.mechanism ?? "servo";
  const isDirectPlotterProtocol =
    mode === "vinyl_plotter" &&
    (vinylMech === "gpgl" || vinylMech === "hpgl" || vinylMech === "dmpl");
  const plotterProtocolLabel = isDirectPlotterProtocol ? vinylMech.toUpperCase() : null;

  return {
    mode,
    modeLabelTr: MODE_LABELS_TR[mode],
    modeLabelEn: MODE_LABELS_EN[mode],
    isDirectPlotterProtocol,
    plotterProtocolLabel,

    laserTools: mode === "laser",
    laserImageProcessing: mode === "laser",
    laserFire: mode === "laser",
    laserModeWarning: mode === "laser",
    airAssistAndConstantPower: mode === "laser",
    powerPercentControl: mode === "laser",
    cncCamTools: mode === "cnc",
    wcsFixtures: mode === "cnc" || mode === "laser",
    zAxisControl:
      mode === "cnc" ||
      mode === "laser" ||
      (mode === "vinyl_plotter" && vinylMech === "z_axis"),
    pcbImport: mode === "cnc" || mode === "laser",
    vinylProduction: mode === "vinyl_plotter",
    stickerContours: mode === "vinyl_plotter",
    vinylQuickTools: mode === "vinyl_plotter",
    drawbotArt: mode === "drawbot",
    grblDirectControls: !isDirectPlotterProtocol,
    gcodeExport: !isDirectPlotterProtocol,
    cameraCalibration: mode === "laser" || mode === "cnc",
    rotaryBadge: mode === "laser",
    printCutLaserBadge: mode === "laser",

    jobSectionTitleTr: JOB_SECTION_TITLES_TR[mode],
    layerMetricHeaderTr: LAYER_METRIC_HEADERS_TR[mode],
    liveOutputLabelTr: LIVE_OUTPUT_LABELS_TR[mode],
    powerOverrideLabelTr: POWER_OVERRIDE_LABELS_TR[mode],
    showSpindleOrPowerOverride: mode === "laser" || mode === "cnc",
  };
}

export function formatLayerQuickMetric(layer: LayerConfig, caps: ModeCapabilities): string {
  if (layer.isToolLayer) return "—";
  switch (caps.mode) {
    case "cnc":
      return `${layer.speedMmMin}/${layer.cncCutDepthMm ?? 1}mm`;
    case "vinyl_plotter": {
      const spd =
        layer.vinylSpeed && layer.vinylSpeed > 0
          ? layer.vinylSpeed
          : Math.max(1, Math.round(layer.speedMmMin / 60));
      return `V${spd}·F${layer.vinylForce ?? 18}`;
    }
    case "drawbot":
      return `${layer.speedMmMin}/${layer.passes}p`;
    case "laser":
    default:
      return `${layer.speedMmMin}/${layer.powerPercent}%`;
  }
}

export interface IncompatibleModalPatch {
  laserToolsModalOpen?: false;
  adjustImageModalOpen?: false;
  laserFireActive?: false;
  camBamToolsModalOpen?: false;
  pcbModalOpen?: false;
  vinylProductionModalOpen?: false;
  drawbotArtModalOpen?: false;
  cameraModalOpen?: false;
  firmwareModalOpen?: false;
}

export function getIncompatibleModalPatch(caps: ModeCapabilities): IncompatibleModalPatch {
  const patch: IncompatibleModalPatch = {};
  if (!caps.laserTools) patch.laserToolsModalOpen = false;
  if (!caps.laserImageProcessing) patch.adjustImageModalOpen = false;
  if (!caps.laserFire) patch.laserFireActive = false;
  if (!caps.cncCamTools) patch.camBamToolsModalOpen = false;
  if (!caps.pcbImport) patch.pcbModalOpen = false;
  if (!caps.vinylProduction) patch.vinylProductionModalOpen = false;
  if (!caps.drawbotArt) patch.drawbotArtModalOpen = false;
  if (!caps.cameraCalibration) patch.cameraModalOpen = false;
  if (!caps.grblDirectControls) patch.firmwareModalOpen = false;
  return patch;
}
