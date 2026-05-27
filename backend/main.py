from __future__ import annotations

from dataclasses import dataclass

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from rdkit import Chem
from rdkit.Chem import Crippen, Descriptors, rdMolDescriptors

app = FastAPI(title="ChemAIDraw API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://127.0.0.1:3000", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


class MoleculeRequest(BaseModel):
    smiles: str = Field(min_length=1)


class AnalogRequest(MoleculeRequest):
    atom_index: int = Field(ge=0)
    count: int = Field(default=10, ge=1, le=10)


@dataclass(frozen=True)
class Fragment:
    name: str
    atoms: tuple[int, ...]
    bonds: tuple[tuple[int, int, Chem.BondType], ...]


PROPERTY_LABELS = {
    "mw": "Molecular weight",
    "clogp": "cLogP",
    "tpsa": "TPSA",
    "hba": "HBA",
    "hbd": "HBD",
    "rotb": "Rotatable bonds",
}

FRAGMENTS = (
    Fragment("fluoro", (9,), ()),
    Fragment("chloro", (17,), ()),
    Fragment("bromo", (35,), ()),
    Fragment("iodo", (53,), ()),
    Fragment("methyl", (6,), ()),
    Fragment("hydroxy", (8,), ()),
    Fragment("amino", (7,), ()),
    Fragment("cyano", (6, 7), ((0, 1, Chem.BondType.TRIPLE),)),
    Fragment("methoxy", (8, 6), ((0, 1, Chem.BondType.SINGLE),)),
    Fragment("ethyl", (6, 6), ((0, 1, Chem.BondType.SINGLE),)),
    Fragment("formyl", (6, 8), ((0, 1, Chem.BondType.DOUBLE),)),
    Fragment("trifluoromethyl", (6, 9, 9, 9), (
        (0, 1, Chem.BondType.SINGLE),
        (0, 2, Chem.BondType.SINGLE),
        (0, 3, Chem.BondType.SINGLE),
    )),
)

REPLACEMENT_ELEMENTS = (
    ("carbon", 6),
    ("nitrogen", 7),
    ("oxygen", 8),
    ("sulfur", 16),
)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/sites")
def sites(payload: MoleculeRequest) -> dict:
    mol = _parse_molecule(payload.smiles)
    canonical = Chem.MolToSmiles(mol, canonical=True)

    return {
        "canonical_smiles": canonical,
        "sites": [
            {
                "atom_index": atom.GetIdx(),
                "symbol": atom.GetSymbol(),
                "label": _atom_label(atom),
                "degree": atom.GetDegree(),
                "implicit_hydrogens": atom.GetTotalNumHs(),
                "aromatic": atom.GetIsAromatic(),
            }
            for atom in mol.GetAtoms()
        ],
    }


@app.post("/analogs")
def analogs(payload: AnalogRequest) -> dict:
    parent = _parse_molecule(payload.smiles)

    if payload.atom_index >= parent.GetNumAtoms():
        raise HTTPException(status_code=400, detail="Replacement site is outside the molecule atom range.")

    parent_smiles = Chem.MolToSmiles(parent, canonical=True)
    parent_properties = _properties(parent)
    generated = _generate_analogs(parent, payload.atom_index, payload.count)

    if len(generated) < payload.count:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Only {len(generated)} valid analogs could be generated at atom "
                f"{payload.atom_index}. Select another atom with available valence."
            ),
        )

    return {
        "parent_smiles": parent_smiles,
        "parent_properties": parent_properties,
        "property_labels": PROPERTY_LABELS,
        "analogs": [
            {
                "smiles": smiles,
                "transformation": transformation,
                "properties": properties,
                "deltas": {
                    key: round(properties[key] - parent_properties[key], 3)
                    for key in parent_properties
                },
            }
            for smiles, transformation, properties in generated
        ],
    }


def _parse_molecule(smiles: str) -> Chem.Mol:
    mol = Chem.MolFromSmiles(smiles.strip())
    if mol is None:
        raise HTTPException(status_code=400, detail="Invalid SMILES.")

    try:
        Chem.SanitizeMol(mol)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid molecule: {exc}") from exc

    return mol


def _properties(mol: Chem.Mol) -> dict[str, float]:
    return {
        "mw": round(Descriptors.MolWt(mol), 3),
        "clogp": round(Crippen.MolLogP(mol), 3),
        "tpsa": round(rdMolDescriptors.CalcTPSA(mol), 3),
        "hba": float(rdMolDescriptors.CalcNumLipinskiHBA(mol)),
        "hbd": float(rdMolDescriptors.CalcNumLipinskiHBD(mol)),
        "rotb": float(rdMolDescriptors.CalcNumRotatableBonds(mol)),
    }


def _atom_label(atom: Chem.Atom) -> str:
    pieces = [f"{atom.GetIdx()}:{atom.GetSymbol()}"]
    if atom.GetIsAromatic():
        pieces.append("aromatic")
    if atom.GetTotalNumHs() > 0:
        pieces.append(f"H{atom.GetTotalNumHs()}")
    return " ".join(pieces)


def _generate_analogs(parent: Chem.Mol, atom_index: int, count: int) -> list[tuple[str, str, dict[str, float]]]:
    seen = {Chem.MolToSmiles(parent, canonical=True)}
    analogs: list[tuple[str, str, dict[str, float]]] = []

    for name, atomic_num in REPLACEMENT_ELEMENTS:
        if len(analogs) >= count:
            break
        candidate = _replace_atom(parent, atom_index, atomic_num)
        _append_if_valid(candidate, f"atom replacement: {name}", seen, analogs)

    atom = parent.GetAtomWithIdx(atom_index)
    if atom.GetTotalNumHs() > 0:
        for fragment in FRAGMENTS:
            if len(analogs) >= count:
                break
            candidate = _append_fragment(parent, atom_index, fragment)
            _append_if_valid(candidate, f"H replacement: {fragment.name}", seen, analogs)

    return analogs[:count]


def _replace_atom(parent: Chem.Mol, atom_index: int, atomic_num: int) -> Chem.RWMol:
    candidate = Chem.RWMol(parent)
    atom = candidate.GetAtomWithIdx(atom_index)
    if atom.GetAtomicNum() == atomic_num:
        return candidate

    atom.SetAtomicNum(atomic_num)
    atom.SetFormalCharge(0)
    atom.SetNoImplicit(False)
    atom.SetNumExplicitHs(0)
    return candidate


def _append_fragment(parent: Chem.Mol, atom_index: int, fragment: Fragment) -> Chem.RWMol:
    candidate = Chem.RWMol(parent)
    offset = candidate.GetNumAtoms()

    for atomic_num in fragment.atoms:
        atom = Chem.Atom(atomic_num)
        atom.SetNoImplicit(False)
        candidate.AddAtom(atom)

    candidate.AddBond(atom_index, offset, Chem.BondType.SINGLE)
    for begin, end, bond_type in fragment.bonds:
        candidate.AddBond(offset + begin, offset + end, bond_type)

    return candidate


def _append_if_valid(
    candidate: Chem.RWMol,
    transformation: str,
    seen: set[str],
    analogs: list[tuple[str, str, dict[str, float]]],
) -> None:
    try:
        mol = candidate.GetMol()
        Chem.SanitizeMol(mol)
    except (ValueError, RuntimeError):
        return

    smiles = Chem.MolToSmiles(mol, canonical=True)
    if smiles in seen:
        return

    seen.add(smiles)
    analogs.append((smiles, transformation, _properties(mol)))
