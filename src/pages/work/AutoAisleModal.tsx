import React, { useMemo, useState } from "react";
import { Button, InputNumber, Modal, Switch, Tag } from "antd";
import { CheckCircle2, Grid, AlertTriangle, XCircle } from "lucide-react";
import type { AutoAisleParams, ClearanceStatus } from "../../lib/workTypes";

interface Props {
  open: boolean;
  defaultTurningRadius: number;
  hasToteAsset: boolean;
  onCancel: () => void;
  onGenerate: (params: AutoAisleParams) => void;
}

export default function AutoAisleModal({
  open,
  defaultTurningRadius,
  hasToteAsset,
  onCancel,
  onGenerate,
}: Props) {
  const [rows, setRows] = useState(4);
  const [baysPerRow, setBaysPerRow] = useState(6);
  const [bayPitch, setBayPitch] = useState(1.25);
  const [aisleWidth, setAisleWidth] = useState(2.2);
  const [doubleDeep, setDoubleDeep] = useState(true);
  const [crossAisleGap, setCrossAisleGap] = useState(1.8);
  const [originX, setOriginX] = useState(-4.0);
  const [originZ, setOriginZ] = useState(0.5);
  const [populateTotes, setPopulateTotes] = useState(true);
  const [turningRadius, setTurningRadius] = useState(defaultTurningRadius);

  const summary = useMemo(() => {
    const rackW = 1.14;
    const rackD = 0.86;
    const flueGap = 0.08;
    const hasCross = crossAisleGap > 0 && baysPerRow >= 4;
    const totalW = Math.max(rackW, (baysPerRow - 1) * bayPitch + rackW + (hasCross ? crossAisleGap : 0));

    let zCursor = 0;
    for (let r = 1; r < rows; r++) {
      if (doubleDeep && r % 2 === 1) zCursor += rackD + flueGap;
      else zCursor += aisleWidth + rackD;
    }
    const totalD = zCursor + rackD;
    const totalRacks = rows * baysPerRow;
    const totalTotes = populateTotes && hasToteAsset ? totalRacks * 4 : 0;

    const minClearance = Number((aisleWidth - turningRadius * 2).toFixed(2));
    const status: ClearanceStatus =
      minClearance < 0 ? "collision" : minClearance < 0.35 ? "tight" : "pass";

    return { totalW, totalD, totalRacks, totalTotes, minClearance, status };
  }, [rows, baysPerRow, bayPitch, aisleWidth, doubleDeep, crossAisleGap, populateTotes, hasToteAsset, turningRadius]);

  return (
    <Modal
      open={open}
      onCancel={onCancel}
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          <Grid size={16} style={{ color: "var(--evol-accent-text)" }} />
          <span>Auto-Aisle Rack Generator</span>
        </span>
      }
      width={480}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          Cancel
        </Button>,
        <Button
          key="gen"
          type="primary"
          className="btn-glow"
          onClick={() =>
            onGenerate({
              rows,
              baysPerRow,
              bayPitch,
              aisleWidth,
              doubleDeep,
              crossAisleGap,
              originX,
              originZ,
              populateTotes: populateTotes && hasToteAsset,
              turningRadius,
            })
          }
        >
          Generate {summary.totalRacks} Racks
        </Button>,
      ]}
    >
      <div className="auto-aisle-form">
        <div className="auto-aisle-grid">
          <label>
            <span>Rack Rows</span>
            <InputNumber min={1} max={16} step={1} value={rows} onChange={(v) => setRows(v ?? 2)} />
          </label>
          <label>
            <span>Bays / Row</span>
            <InputNumber min={1} max={24} step={1} value={baysPerRow} onChange={(v) => setBaysPerRow(v ?? 4)} />
          </label>
          <label>
            <span>Bay Pitch (m)</span>
            <InputNumber min={1.1} max={3.0} step={0.05} value={bayPitch} onChange={(v) => setBayPitch(v ?? 1.25)} />
          </label>
          <label>
            <span>Aisle Width (m)</span>
            <InputNumber min={0.8} max={6.0} step={0.1} value={aisleWidth} onChange={(v) => setAisleWidth(v ?? 2.0)} />
          </label>
          <label>
            <span>Cross-Aisle Gap (m)</span>
            <InputNumber min={0} max={5.0} step={0.1} value={crossAisleGap} onChange={(v) => setCrossAisleGap(v ?? 0)} />
          </label>
          <label>
            <span>AMR Turn Radius (m)</span>
            <InputNumber min={0.25} max={2.5} step={0.05} value={turningRadius} onChange={(v) => setTurningRadius(v ?? 0.75)} />
          </label>
          <label>
            <span>Origin X (m)</span>
            <InputNumber min={-35} max={35} step={0.5} value={originX} onChange={(v) => setOriginX(v ?? 0)} />
          </label>
          <label>
            <span>Origin Z (m)</span>
            <InputNumber min={-35} max={35} step={0.5} value={originZ} onChange={(v) => setOriginZ(v ?? 0)} />
          </label>
        </div>

        <div className="auto-aisle-toggles">
          <div className="work-pref-row">
            <span>Back-to-Back Double-Deep Pairs</span>
            <Switch size="small" checked={doubleDeep} onChange={setDoubleDeep} />
          </div>
          <div className="work-pref-row">
            <span>Populate Shelf Totes (2 levels)</span>
            <Switch size="small" checked={populateTotes && hasToteAsset} disabled={!hasToteAsset} onChange={setPopulateTotes} />
          </div>
        </div>

        <div className={`auto-aisle-preview status-${summary.status}`}>
          <div className="auto-aisle-preview-row">
            <span>Footprint</span>
            <b>{summary.totalW.toFixed(1)} × {summary.totalD.toFixed(1)} m</b>
          </div>
          <div className="auto-aisle-preview-row">
            <span>Generated Entities</span>
            <b>
              {summary.totalRacks} racks{summary.totalTotes > 0 ? ` + ${summary.totalTotes} totes` : ""}
            </b>
          </div>
          <div className="auto-aisle-preview-row">
            <span>Turning Clearance (2R = {(turningRadius * 2).toFixed(2)}m)</span>
            <Tag
              color={summary.status === "pass" ? "green" : summary.status === "tight" ? "gold" : "red"}
              style={{ marginRight: 0, display: "inline-flex", alignItems: "center", gap: 4 }}
            >
              {summary.status === "pass" && <CheckCircle2 size={12} />}
              {summary.status === "tight" && <AlertTriangle size={12} />}
              {summary.status === "collision" && <XCircle size={12} />}
              {summary.status.toUpperCase()} ({summary.minClearance >= 0 ? "+" : ""}
              {summary.minClearance.toFixed(2)}m)
            </Tag>
          </div>
        </div>
      </div>
    </Modal>
  );
}
