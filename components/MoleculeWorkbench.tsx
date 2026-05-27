"use client";

import { useMemo, useState } from "react";
import { Editor } from "ketcher-react";
import { StandaloneStructServiceProvider } from "ketcher-standalone";

type KetcherApi = {
  getSmiles: () => Promise<string>;
};

type RDKitModule = {
  get_mol: (smiles: string) => RDKitMol | null;
};

type RDKitLoader = (options?: { locateFile?: () => string }) => Promise<RDKitModule>;

type RDKitMol = {
  get_descriptors: () => string;
  get_smiles: () => string;
  get_svg: (width?: number, height?: number) => string;
  is_valid?: () => boolean;
  delete: () => void;
};

type Descriptor = {
  label: string;
  value: string;
};

type AnalysisResult = {
  canonicalSmiles: string;
  descriptors: Descriptor[];
  structureSvg: string;
};

type ReplacementSite = {
  atom_index: number;
  symbol: string;
  label: string;
  degree: number;
  implicit_hydrogens: number;
  aromatic: boolean;
};

type SiteResponse = {
  canonical_smiles: string;
  sites: ReplacementSite[];
};

type Analog = {
  smiles: string;
  transformation: string;
  properties: Record<string, number>;
  deltas: Record<string, number>;
  structureSvg?: string;
};

type AnalogResponse = {
  parent_smiles: string;
  parent_properties: Record<string, number>;
  property_labels: Record<string, string>;
  analogs: Analog[];
};

declare global {
  interface Window {
    ketcher?: KetcherApi;
  }
}

let rdkitModulePromise: Promise<RDKitModule> | null = null;

const API_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000";

const descriptorLabels: Record<string, string> = {
  amw: "Molecular weight",
  CrippenClogP: "cLogP",
  CrippenMR: "Molar refractivity",
  lipinskiHBA: "H-bond acceptors",
  lipinskiHBD: "H-bond donors",
  NumRotatableBonds: "Rotatable bonds",
  tpsa: "TPSA",
  NumAtoms: "Atom count",
  NumHeavyAtoms: "Heavy atom count",
  NumHeteroatoms: "Heteroatom count",
  NumRings: "Ring count",
  NumAromaticRings: "Aromatic ring count",
};

const descriptorOrder = [
  "amw",
  "CrippenClogP",
  "tpsa",
  "lipinskiHBA",
  "lipinskiHBD",
  "NumRotatableBonds",
  "NumAtoms",
  "NumHeavyAtoms",
  "NumHeteroatoms",
  "NumRings",
  "NumAromaticRings",
  "CrippenMR",
];

const analogPropertyOrder = ["mw", "clogp", "tpsa", "hba", "hbd", "rotb"];

function getRDKitModule() {
  if (!rdkitModulePromise) {
    rdkitModulePromise = import("@rdkit/rdkit").then((module) => {
      const loader = (("default" in module ? module.default : module) ||
        window.initRDKitModule) as RDKitLoader | undefined;

      if (typeof loader !== "function") {
        throw new Error("RDKit.js failed to initialize.");
      }

      return loader({
        locateFile: () => "/_next/static/chunks/RDKit_minimal.wasm",
      });
    });
  }

  return rdkitModulePromise;
}

function formatDescriptorValue(value: unknown) {
  if (typeof value === "number") {
    return Number.isInteger(value) ? value.toString() : value.toFixed(3);
  }

  return String(value);
}

function formatDelta(value: number) {
  if (value === 0) {
    return "0";
  }

  return `${value > 0 ? "+" : ""}${value.toFixed(3)}`;
}

function pickDescriptors(rawDescriptors: Record<string, unknown>): Descriptor[] {
  return descriptorOrder
    .filter((key) => rawDescriptors[key] !== undefined && rawDescriptors[key] !== null)
    .map((key) => ({
      label: descriptorLabels[key] ?? key,
      value: formatDescriptorValue(rawDescriptors[key]),
    }));
}

async function analyzeSmiles(smiles: string): Promise<AnalysisResult> {
  const RDKit = await getRDKitModule();
  const mol = RDKit.get_mol(smiles);

  if (!mol) {
    throw new Error("RDKit.js could not parse this molecule as a valid SMILES string.");
  }

  try {
    if (mol.is_valid && !mol.is_valid()) {
      throw new Error("RDKit.js found an invalid valence or molecular structure.");
    }

    const rawDescriptors = JSON.parse(mol.get_descriptors()) as Record<string, unknown>;
    const descriptors = pickDescriptors(rawDescriptors);

    if (descriptors.length === 0) {
      throw new Error("RDKit.js did not return descriptors for this molecule.");
    }

    return {
      canonicalSmiles: mol.get_smiles(),
      descriptors,
      structureSvg: mol.get_svg(300, 180),
    };
  } finally {
    mol.delete();
  }
}

async function renderStructureSvg(smiles: string, width = 300, height = 180) {
  const RDKit = await getRDKitModule();
  const mol = RDKit.get_mol(smiles);

  if (!mol) {
    throw new Error("RDKit.js could not render this molecule.");
  }

  try {
    if (mol.is_valid && !mol.is_valid()) {
      throw new Error("RDKit.js found an invalid structure while rendering.");
    }

    return mol.get_svg(width, height);
  } finally {
    mol.delete();
  }
}

async function postJson<TResponse>(path: string, body: object): Promise<TResponse> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let message = `Request failed with status ${response.status}.`;
    try {
      const payload = (await response.json()) as { detail?: string };
      if (payload.detail) {
        message = payload.detail;
      }
    } catch {
      // Keep the HTTP status message when the backend has no JSON body.
    }
    throw new Error(message);
  }

  return response.json() as Promise<TResponse>;
}

export function MoleculeWorkbench() {
  const structServiceProvider = useMemo(() => new StandaloneStructServiceProvider(), []);
  const [smilesInput, setSmilesInput] = useState("");
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [sites, setSites] = useState<ReplacementSite[]>([]);
  const [selectedSite, setSelectedSite] = useState("");
  const [analogResult, setAnalogResult] = useState<AnalogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isLoadingSites, setIsLoadingSites] = useState(false);
  const [isGenerating, setIsGenerating] = useState(false);

  async function getWorkingSmiles() {
    const typedSmiles = smilesInput.trim();
    if (typedSmiles) {
      return typedSmiles;
    }

    const ketcher = window.ketcher;
    if (!ketcher) {
      throw new Error("Ketcher is still initializing. Try again in a moment.");
    }

    const ketcherSmiles = (await ketcher.getSmiles()).trim();
    if (!ketcherSmiles) {
      throw new Error("Enter a SMILES or draw a molecule in Ketcher.");
    }

    setSmilesInput(ketcherSmiles);
    return ketcherSmiles;
  }

  async function loadSites(smiles: string) {
    setIsLoadingSites(true);
    try {
      const siteResponse = await postJson<SiteResponse>("/sites", { smiles });
      setSites(siteResponse.sites);
      setSelectedSite(siteResponse.sites[0]?.atom_index.toString() ?? "");
    } finally {
      setIsLoadingSites(false);
    }
  }

  async function handleUseKetcherSmiles() {
    setError(null);

    try {
      const ketcher = window.ketcher;
      if (!ketcher) {
        throw new Error("Ketcher is still initializing. Try again in a moment.");
      }

      const smiles = (await ketcher.getSmiles()).trim();
      if (!smiles) {
        throw new Error("Draw a molecule in Ketcher before reading SMILES.");
      }

      setSmilesInput(smiles);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to read Ketcher SMILES.");
    }
  }

  async function handleAnalyze() {
    setError(null);
    setAnalysis(null);
    setSites([]);
    setSelectedSite("");
    setAnalogResult(null);
    setIsAnalyzing(true);

    try {
      const smiles = await getWorkingSmiles();
      const result = await analyzeSmiles(smiles);
      setAnalysis(result);
      setSmilesInput(result.canonicalSmiles);
      await loadSites(result.canonicalSmiles);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to analyze this molecule.");
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function handleLoadSites() {
    setError(null);
    setSites([]);
    setSelectedSite("");
    setAnalogResult(null);
    setIsAnalyzing(true);

    try {
      const smiles = await getWorkingSmiles();
      const result = await analyzeSmiles(smiles);
      setAnalysis(result);
      setSmilesInput(result.canonicalSmiles);
      await loadSites(result.canonicalSmiles);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to load replacement sites.");
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function handleGenerateAnalogs() {
    setError(null);
    setAnalogResult(null);
    setIsGenerating(true);

    try {
      const smiles = await getWorkingSmiles();
      if (!selectedSite) {
        throw new Error("Select a replacement site first.");
      }

      const result = await postJson<AnalogResponse>("/analogs", {
        smiles,
        atom_index: Number(selectedSite),
        count: 10,
      });

      const analogsWithStructures = await Promise.all(
        result.analogs.map(async (analog) => ({
          ...analog,
          structureSvg: await renderStructureSvg(analog.smiles, 260, 150),
        })),
      );

      setAnalogResult({
        ...result,
        analogs: analogsWithStructures,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to generate analogs.");
    } finally {
      setIsGenerating(false);
    }
  }

  return (
    <main className="app-shell">
      <div className="workbench">
        <section className="editor-panel" aria-label="Ketcher molecule editor">
          <div className="editor-heading">
            <div>
              <h1 className="editor-title">ChemAIDraw</h1>
              <p className="editor-subtitle">Molecule sketcher</p>
            </div>
          </div>
          <div className="ketcher-host">
            <Editor
              errorHandler={(message) => setError(String(message))}
              onInit={(ketcher) => {
                window.ketcher = ketcher as KetcherApi;
              }}
              staticResourcesUrl=""
              structServiceProvider={structServiceProvider}
            />
          </div>
        </section>

        <aside className="descriptor-panel" aria-label="Molecule descriptors and analogs">
          <div className="descriptor-heading">
            <div>
              <h2 className="descriptor-title">Analogs</h2>
              <p className="descriptor-subtitle">RDKit validated</p>
            </div>
          </div>

          <div className="descriptor-content">
            <section className="control-group">
              <label className="field-label" htmlFor="smiles-input">
                SMILES
              </label>
              <textarea
                className="smiles-input"
                id="smiles-input"
                onChange={(event) => setSmilesInput(event.target.value)}
                rows={3}
                spellCheck={false}
                value={smilesInput}
              />
              <div className="button-row">
                <button className="secondary-button" onClick={handleUseKetcherSmiles} type="button">
                  Use Ketcher SMILES
                </button>
                <button
                  className="analyze-button"
                  disabled={isAnalyzing || isLoadingSites}
                  onClick={handleAnalyze}
                  type="button"
                >
                  {isAnalyzing || isLoadingSites ? "Analyzing..." : "Analyze molecule"}
                </button>
              </div>
            </section>

            <section className="control-group">
              <div className="button-row">
                <button
                  className="secondary-button"
                  disabled={isAnalyzing || isLoadingSites}
                  onClick={handleLoadSites}
                  type="button"
                >
                  {isLoadingSites ? "Loading sites..." : "Load sites"}
                </button>
                <select
                  className="site-select"
                  disabled={sites.length === 0}
                  onChange={(event) => setSelectedSite(event.target.value)}
                  value={selectedSite}
                >
                  {sites.length === 0 ? <option value="">No sites loaded</option> : null}
                  {sites.map((site) => (
                    <option key={site.atom_index} value={site.atom_index}>
                      {site.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                className="generate-button"
                disabled={isGenerating || !selectedSite}
                onClick={handleGenerateAnalogs}
                type="button"
              >
                {isGenerating ? "Generating..." : "Generate 10 analogs"}
              </button>
            </section>

            {error ? <div className="error">{error}</div> : null}

            {analysis ? (
              <section className="structure-block">
                <h3>Parent Structure</h3>
                <div
                  aria-label="Parent molecule structure"
                  className="structure-frame parent-structure"
                  dangerouslySetInnerHTML={{ __html: analysis.structureSvg }}
                  role="img"
                />
              </section>
            ) : null}

            {analysis ? (
              <section className="descriptor-table">
                <h3>Descriptor Values</h3>
                {analysis.descriptors.map((descriptor) => (
                  <div className="descriptor-row" key={descriptor.label}>
                    <span className="descriptor-label">{descriptor.label}</span>
                    <span className="descriptor-value">{descriptor.value}</span>
                  </div>
                ))}
              </section>
            ) : null}

            {analogResult ? (
              <section className="analog-results">
                <h3>Generated Analogs</h3>
                <div className="analog-list">
                  {analogResult.analogs.map((analog, index) => (
                    <article className="analog-card" key={analog.smiles}>
                      <div className="analog-card-heading">
                        <span className="analog-rank">{index + 1}</span>
                        <span className="analog-transformation">{analog.transformation}</span>
                      </div>
                      {analog.structureSvg ? (
                        <div
                          aria-label={`Analog ${index + 1} chemical structure`}
                          className="structure-frame analog-structure"
                          dangerouslySetInnerHTML={{ __html: analog.structureSvg }}
                          role="img"
                        />
                      ) : null}
                      <div className="delta-grid">
                        {analogPropertyOrder.map((key) => {
                          const delta = analog.deltas[key] ?? 0;
                          return (
                            <div className="delta-cell" key={key}>
                              <span className="descriptor-label">
                                {analogResult.property_labels[key] ?? key}
                              </span>
                              <span
                                className={`descriptor-value ${
                                  delta > 0 ? "delta-positive" : delta < 0 ? "delta-negative" : ""
                                }`}
                              >
                                {formatDelta(delta)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ) : null}
          </div>
        </aside>
      </div>
    </main>
  );
}
