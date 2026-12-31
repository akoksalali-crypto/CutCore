import { describe, expect, it } from "vitest";
import type { LayerConfig, MachineSettings } from "../types";
import {
  formatLayerQuickMetric,
  getIncompatibleModalPatch,
  resolveModeCapabilities,
} from "./modeCapabilities";

function makeSettings(overrides: Partial<MachineSettings> = {}): MachineSettings {
  return {
    workWidthMm: 400,
    workHeightMm: 400,
    machineOrigin: "bottom_left",
    startFrom: "absolute",
    jobOrigin: "bl",
    wcs: "G54",
    autoHomeOnConnect: false,
    returnToFinishPos: false,
    finishPosMm: [0, 0],
    laserOnWhenFraming: false,
    firePowerPercent: 0.5,
    enableFireButton: true,
    sMax: 1000,
    airAssistCmd: "M8",
    transferMode: "buffered",
    defaultConnectionType: "serial",
    defaultBaudRate: 115200,
    machineMode: "laser",
    ...overrides,
  } as MachineSettings;
}

function makeLayer(overrides: Partial<LayerConfig> = {}): LayerConfig {
  return {
    id: "layer-cut",
    name: "Kesim",
    swatchColor: "#ef4444",
    visible: true,
    output: true,
    mode: "line",
    speedMmMin: 1200,
    powerPercent: 80,
    passes: 2,
    ...overrides,
  } as LayerConfig;
}

describe("resolveModeCapabilities", () => {
  it("isolates laser mode strictly from vinyl, cnc and drawbot tools", () => {
    const caps = resolveModeCapabilities(makeSettings({ machineMode: "laser" }));
    expect(caps.mode).toBe("laser");
    expect(caps.laserTools).toBe(true);
    expect(caps.laserFire).toBe(true);
    expect(caps.laserImageProcessing).toBe(true);
    expect(caps.airAssistAndConstantPower).toBe(true);
    expect(caps.powerPercentControl).toBe(true);
    expect(caps.pcbImport).toBe(true);
    expect(caps.wcsFixtures).toBe(true);
    expect(caps.zAxisControl).toBe(true);
    expect(caps.grblDirectControls).toBe(true);
    expect(caps.gcodeExport).toBe(true);
    expect(caps.cameraCalibration).toBe(true);
    expect(caps.rotaryBadge).toBe(true);
    expect(caps.printCutLaserBadge).toBe(true);

    expect(caps.vinylProduction).toBe(false);
    expect(caps.stickerContours).toBe(false);
    expect(caps.vinylQuickTools).toBe(false);
    expect(caps.cncCamTools).toBe(false);
    expect(caps.drawbotArt).toBe(false);
  });

  it("isolates CNC mode strictly from laser, vinyl and drawbot tools", () => {
    const caps = resolveModeCapabilities(makeSettings({ machineMode: "cnc" }));
    expect(caps.mode).toBe("cnc");
    expect(caps.cncCamTools).toBe(true);
    expect(caps.wcsFixtures).toBe(true);
    expect(caps.zAxisControl).toBe(true);
    expect(caps.pcbImport).toBe(true);
    expect(caps.cameraCalibration).toBe(true);
    expect(caps.grblDirectControls).toBe(true);
    expect(caps.gcodeExport).toBe(true);
    expect(caps.showSpindleOrPowerOverride).toBe(true);

    expect(caps.laserTools).toBe(false);
    expect(caps.laserFire).toBe(false);
    expect(caps.laserImageProcessing).toBe(false);
    expect(caps.airAssistAndConstantPower).toBe(false);
    expect(caps.powerPercentControl).toBe(false);
    expect(caps.vinylProduction).toBe(false);
    expect(caps.stickerContours).toBe(false);
    expect(caps.drawbotArt).toBe(false);
  });

  it("hides GRBL and Z controls for direct plotter protocols (GP-GL / HPGL / DMPL)", () => {
    for (const mechanism of ["gpgl", "hpgl", "dmpl"] as const) {
      const caps = resolveModeCapabilities(
        makeSettings({
          machineMode: "vinyl_plotter",
          vinyl: { mechanism } as MachineSettings["vinyl"],
        }),
      );
      expect(caps.isDirectPlotterProtocol).toBe(true);
      expect(caps.plotterProtocolLabel).toBe(mechanism.toUpperCase());
      expect(caps.vinylProduction).toBe(true);
      expect(caps.stickerContours).toBe(true);
      expect(caps.vinylQuickTools).toBe(true);

      expect(caps.grblDirectControls).toBe(false);
      expect(caps.gcodeExport).toBe(false);
      expect(caps.zAxisControl).toBe(false);
      expect(caps.wcsFixtures).toBe(false);
      expect(caps.pcbImport).toBe(false);
      expect(caps.laserTools).toBe(false);
      expect(caps.laserFire).toBe(false);
      expect(caps.laserImageProcessing).toBe(false);
      expect(caps.cncCamTools).toBe(false);
      expect(caps.drawbotArt).toBe(false);
    }
  });

  it("keeps GRBL/G-code enabled for servo vinyl plotters and adds Z for z_axis plotters", () => {
    const servoCaps = resolveModeCapabilities(
      makeSettings({
        machineMode: "vinyl_plotter",
        vinyl: { mechanism: "servo" } as MachineSettings["vinyl"],
      }),
    );
    expect(servoCaps.isDirectPlotterProtocol).toBe(false);
    expect(servoCaps.plotterProtocolLabel).toBeNull();
    expect(servoCaps.grblDirectControls).toBe(true);
    expect(servoCaps.gcodeExport).toBe(true);
    expect(servoCaps.zAxisControl).toBe(false);

    const zCaps = resolveModeCapabilities(
      makeSettings({
        machineMode: "vinyl_plotter",
        vinyl: { mechanism: "z_axis" } as MachineSettings["vinyl"],
      }),
    );
    expect(zCaps.grblDirectControls).toBe(true);
    expect(zCaps.gcodeExport).toBe(true);
    expect(zCaps.zAxisControl).toBe(true);
  });

  it("configures drawbot mode as a clean pen-plotter workspace", () => {
    const caps = resolveModeCapabilities(makeSettings({ machineMode: "drawbot" }));
    expect(caps.mode).toBe("drawbot");
    expect(caps.drawbotArt).toBe(true);
    expect(caps.grblDirectControls).toBe(true);
    expect(caps.gcodeExport).toBe(true);
    expect(caps.showSpindleOrPowerOverride).toBe(false);

    expect(caps.laserFire).toBe(false);
    expect(caps.laserTools).toBe(false);
    expect(caps.laserImageProcessing).toBe(false);
    expect(caps.cncCamTools).toBe(false);
    expect(caps.vinylProduction).toBe(false);
    expect(caps.stickerContours).toBe(false);
    expect(caps.pcbImport).toBe(false);
    expect(caps.zAxisControl).toBe(false);
    expect(caps.wcsFixtures).toBe(false);
  });
});

describe("formatLayerQuickMetric", () => {
  it("formats metrics according to the active mode and returns dash for tool layers", () => {
    const toolLayer = makeLayer({ isToolLayer: true });
    expect(
      formatLayerQuickMetric(toolLayer, resolveModeCapabilities(makeSettings({ machineMode: "laser" }))),
    ).toBe("—");

    const layer = makeLayer({
      speedMmMin: 1200,
      powerPercent: 75,
      passes: 3,
      cncCutDepthMm: 2.5,
      vinylSpeed: 15,
      vinylForce: 22,
    });
    expect(
      formatLayerQuickMetric(layer, resolveModeCapabilities(makeSettings({ machineMode: "laser" }))),
    ).toBe("1200/75%");
    expect(
      formatLayerQuickMetric(layer, resolveModeCapabilities(makeSettings({ machineMode: "cnc" }))),
    ).toBe("1200/2.5mm");
    expect(
      formatLayerQuickMetric(
        layer,
        resolveModeCapabilities(
          makeSettings({
            machineMode: "vinyl_plotter",
            vinyl: { mechanism: "gpgl" } as MachineSettings["vinyl"],
          }),
        ),
      ),
    ).toBe("V15·F22");
    expect(
      formatLayerQuickMetric(layer, resolveModeCapabilities(makeSettings({ machineMode: "drawbot" }))),
    ).toBe("1200/3p");
  });
});

describe("getIncompatibleModalPatch", () => {
  it("closes all incompatible modals and active laser fire when switching to GP-GL vinyl", () => {
    const caps = resolveModeCapabilities(
      makeSettings({
        machineMode: "vinyl_plotter",
        vinyl: { mechanism: "gpgl" } as MachineSettings["vinyl"],
      }),
    );
    expect(getIncompatibleModalPatch(caps)).toEqual({
      laserToolsModalOpen: false,
      adjustImageModalOpen: false,
      laserFireActive: false,
      camBamToolsModalOpen: false,
      pcbModalOpen: false,
      vinylProductionModalOpen: undefined,
      drawbotArtModalOpen: false,
      cameraModalOpen: false,
      firmwareModalOpen: false,
    });
  });

  it("keeps laser and PCB modals open in laser mode while closing vinyl, CNC and drawbot modals", () => {
    const caps = resolveModeCapabilities(makeSettings({ machineMode: "laser" }));
    const patch = getIncompatibleModalPatch(caps);
    expect(patch.laserToolsModalOpen).toBeUndefined();
    expect(patch.laserFireActive).toBeUndefined();
    expect(patch.pcbModalOpen).toBeUndefined();
    expect(patch.cameraModalOpen).toBeUndefined();
    expect(patch.firmwareModalOpen).toBeUndefined();
    expect(patch.vinylProductionModalOpen).toBe(false);
    expect(patch.camBamToolsModalOpen).toBe(false);
    expect(patch.drawbotArtModalOpen).toBe(false);
  });
});
