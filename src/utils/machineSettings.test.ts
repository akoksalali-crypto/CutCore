import { describe, expect, it } from "vitest";
import type { MachineOrigin, PrintCutSettings, RotarySettings } from "../types";
import {
  DEFAULT_MACHINE_SETTINGS,
  buildMachineConfig,
  canvasToMachineMm,
  computeAnchorOnBounds,
  machineOriginCornerCanvas,
  machineToCanvasMm,
  originFlips,
  sanitizeMachineSettings,
} from "./machineSettings";

describe("machineSettings", () => {
  describe("sanitizeMachineSettings", () => {
    it("returns safe defaults for an empty object", () => {
      const s = sanitizeMachineSettings({});
      expect(s.workWidthMm).toBe(DEFAULT_MACHINE_SETTINGS.workWidthMm);
      expect(s.workHeightMm).toBe(DEFAULT_MACHINE_SETTINGS.workHeightMm);
      expect(s.machineMode).toBe("vinyl_plotter");
      expect(sanitizeMachineSettings({ machineMode: "laser" }).machineMode).toBe("vinyl_plotter");
      expect(s.machineOrigin).toBe("bottom_left");
      expect(s.sMax).toBe(1000);
      expect(s.airAssistCmd).toBe("M8");
      expect(s.enableFireButton).toBe(true);
      expect(s.enableDtr).toBe(true);
      expect(s.optimization.cutInnerFirst).toBe(true);
      expect(s.optimization.reduceTravel).toBe(true);
    });

    it("clamps invalid, negative, and NaN numeric values", () => {
      const s = sanitizeMachineSettings({
        workWidthMm: Number.NaN,
        workHeightMm: 99999,
        sMax: -50,
        rapidFeedMmMin: 10,
        accelXMmS2: 0,
        accelYMmS2: Number.POSITIVE_INFINITY,
        arcToleranceMm: 5,
        firePowerPercent: 25,
        defaultBaudRate: 100,
        defaultTcpPort: 70000,
        pointerOffsetXMm: -999,
        pointerOffsetYMm: 500,
        optimization: {
          cutInnerFirst: false,
          removeOverlappingLines: true,
          overlapToleranceMm: -1,
          orderBy: "invalid" as "layer",
          reduceTravel: false,
          hideBacklash: true,
        },
        cnc: {
          safeZMm: -5,
          maxRpm: 100,
          probePlateMm: -2,
        },
      });

      expect(s.workWidthMm).toBe(DEFAULT_MACHINE_SETTINGS.workWidthMm);
      expect(s.workHeightMm).toBe(5000);
      expect(s.sMax).toBe(1);
      expect(s.rapidFeedMmMin).toBe(100);
      expect(s.accelXMmS2).toBe(10);
      expect(s.accelYMmS2).toBe(1000);
      expect(s.arcToleranceMm).toBe(0.5);
      expect(s.firePowerPercent).toBe(2.0);
      expect(s.defaultBaudRate).toBe(9600);
      expect(s.defaultTcpPort).toBe(65535);
      expect(s.pointerOffsetXMm).toBe(-200);
      expect(s.pointerOffsetYMm).toBe(200);
      expect(s.optimization.overlapToleranceMm).toBe(0.005);
      expect(s.optimization.orderBy).toBe("layer");
      expect(s.optimization.cutInnerFirst).toBe(false);
      expect(s.cnc?.safeZMm).toBe(1);
      expect(s.cnc?.maxRpm).toBe(1000);
      expect(s.cnc?.probePlateMm).toBe(0);
    });

    it("preserves valid LightBurn device settings", () => {
      const s = sanitizeMachineSettings({
        sMax: 255,
        airAssistCmd: "M7",
        pointerOffsetEnabled: true,
        pointerOffsetXMm: 12.3456,
        pointerOffsetYMm: -4.5,
        fastWhitespaceEnabled: true,
        fastWhitespaceSpeedMmMin: 9000,
        relativeZOnly: true,
        enableDtr: false,
        defaultConnectionType: "tcp",
        defaultTcpHost: " 10.0.0.42 ",
        defaultTcpPort: 8080,
        transferMode: "synchronous",
      });

      expect(s.sMax).toBe(255);
      expect(s.airAssistCmd).toBe("M7");
      expect(s.pointerOffsetEnabled).toBe(true);
      expect(s.pointerOffsetXMm).toBe(12.346);
      expect(s.pointerOffsetYMm).toBe(-4.5);
      expect(s.fastWhitespaceEnabled).toBe(true);
      expect(s.fastWhitespaceSpeedMmMin).toBe(9000);
      expect(s.relativeZOnly).toBe(true);
      expect(s.enableDtr).toBe(false);
      expect(s.defaultConnectionType).toBe("tcp");
      expect(s.defaultTcpHost).toBe("10.0.0.42");
      expect(s.defaultTcpPort).toBe(8080);
      expect(s.transferMode).toBe("synchronous");
    });

    it("filters malformed scanningOffsets entries", () => {
      const s = sanitizeMachineSettings({
        scanningOffsets: [
          { speedMmMin: 1000, lineShiftMm: 0.1234 },
          { speedMmMin: Number.NaN, lineShiftMm: 0.2 },
          { speedMmMin: -50, lineShiftMm: 9 },
        ],
      });

      expect(s.scanningOffsets).toEqual([
        { speedMmMin: 1000, lineShiftMm: 0.123 },
        { speedMmMin: 0, lineShiftMm: 5 },
      ]);
    });
  });

  describe("originFlips & coordinate round-trips", () => {
    const origins: MachineOrigin[] = [
      "bottom_left",
      "top_left",
      "bottom_right",
      "top_right",
    ];

    it("maps flip flags accurately for all 4 origins", () => {
      expect(originFlips("bottom_left")).toEqual({ flipX: false, flipY: false });
      expect(originFlips("top_left")).toEqual({ flipX: false, flipY: true });
      expect(originFlips("bottom_right")).toEqual({ flipX: true, flipY: false });
      expect(originFlips("top_right")).toEqual({ flipX: true, flipY: true });
    });

    it("round-trips canvasToMachineMm and machineToCanvasMm for all 4 origins", () => {
      const workW = 400;
      const workH = 300;
      for (const origin of origins) {
        const [mx, my] = canvasToMachineMm(120, 75, workW, workH, origin);
        const [cx, cy] = machineToCanvasMm(mx, my, workW, workH, origin);
        expect(cx).toBeCloseTo(120, 6);
        expect(cy).toBeCloseTo(75, 6);
      }
    });

    it("computes machineOriginCornerCanvas for each corner", () => {
      expect(machineOriginCornerCanvas(400, 300, "bottom_left")).toEqual([0, 0]);
      expect(machineOriginCornerCanvas(400, 300, "top_left")).toEqual([0, 300]);
      expect(machineOriginCornerCanvas(400, 300, "bottom_right")).toEqual([400, 0]);
      expect(machineOriginCornerCanvas(400, 300, "top_right")).toEqual([400, 300]);
    });
  });

  describe("computeAnchorOnBounds", () => {
    const bounds = { minX: 10, minY: 20, maxX: 50, maxY: 80 };

    it("returns exact coordinates for corners, edges, and center", () => {
      expect(computeAnchorOnBounds(bounds, "bl")).toEqual([10, 20]);
      expect(computeAnchorOnBounds(bounds, "bc")).toEqual([30, 20]);
      expect(computeAnchorOnBounds(bounds, "br")).toEqual([50, 20]);
      expect(computeAnchorOnBounds(bounds, "ml")).toEqual([10, 50]);
      expect(computeAnchorOnBounds(bounds, "mc")).toEqual([30, 50]);
      expect(computeAnchorOnBounds(bounds, "mr")).toEqual([50, 50]);
      expect(computeAnchorOnBounds(bounds, "tl")).toEqual([10, 80]);
      expect(computeAnchorOnBounds(bounds, "tc")).toEqual([30, 80]);
      expect(computeAnchorOnBounds(bounds, "tr")).toEqual([50, 80]);
    });
  });

  describe("buildMachineConfig", () => {
    it("maps settings, rotary, and printCut fields into MachineConfig", () => {
      const rotary: RotarySettings = {
        enabled: true,
        diameterMm: 50,
        mmPerRotation: 100,
      };
      const printCut: PrintCutSettings = {
        enabled: false,
        designP1: [0, 0],
        designP2: [10, 0],
        machineP1: [0, 0],
        machineP2: [10, 0],
        scale: true,
      };
      const settings = sanitizeMachineSettings({
        workWidthMm: 450,
        workHeightMm: 450,
        machineOrigin: "top_left",
        airAssistCmd: "M7",
        pointerOffsetEnabled: true,
        pointerOffsetXMm: 5,
        pointerOffsetYMm: -2,
        enableArcFitting: true,
        arcToleranceMm: 0.08,
      });

      const cfg = buildMachineConfig({
        workWidthMm: 450,
        workHeightMm: 450,
        sMax: 1000,
        rotary,
        printCut,
        machineSettings: settings,
        currentPosMm: [12, 34],
      });

      expect(cfg.workWidthMm).toBe(450);
      expect(cfg.sMax).toBe(1000);
      expect(cfg.rotaryEnabled).toBe(true);
      expect(cfg.rotaryDiameterMm).toBe(50);
      expect(cfg.machineOrigin).toBe("top_left");
      expect(cfg.currentPosMm).toEqual([12, 34]);
      expect(cfg.airAssistCmd).toBe("M7");
      expect(cfg.pointerOffsetEnabled).toBe(true);
      expect(cfg.pointerOffsetXMm).toBe(5);
      expect(cfg.pointerOffsetYMm).toBe(-2);
      expect(cfg.enableArcFitting).toBe(true);
      expect(cfg.arcToleranceMm).toBe(0.08);
    });
  });

  describe("vinyl print calibration preservation", () => {
    it("preserves and clamps printCalOffset and printCalScale fields", () => {
      const s = sanitizeMachineSettings({
        vinyl: {
          mechanism: "gpgl",
          penUpVal: 90,
          penDownVal: 25,
          penDwellSec: 0.08,
          bladeOffsetMm: 0.25,
          swivelMinAngleDeg: 20,
          outputHpgl: false,
          printCalOffsetXMm: -1.25,
          printCalOffsetYMm: 7,
          printCalScaleXPct: 100.4,
          printCalScaleYPct: 99.6,
        },
      });
      expect(s.vinyl?.printCalOffsetXMm).toBe(-1.25);
      expect(s.vinyl?.printCalOffsetYMm).toBe(7);
      expect(s.vinyl?.printCalScaleXPct).toBe(100.4);
      expect(s.vinyl?.printCalScaleYPct).toBe(99.6);
    });
  });
});
