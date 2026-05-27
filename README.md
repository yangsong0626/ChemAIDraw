# ChemAIDraw

Milestone 1 implements an AI-native molecule sketcher shell for medicinal chemists.

## Frontend

- Next.js app
- Ketcher editor in the left panel
- RDKit.js validation and descriptors in the right panel
- `Analyze molecule` extracts SMILES from Ketcher, validates with RDKit.js, and renders real descriptor values
- SMILES input, RDKit atom-site selection, backend analog generation, and property deltas

## Backend

The FastAPI backend generates analogs with RDKit. Candidate structures are sanitized with RDKit before they are returned; invalid candidates are discarded.

## Run

```bash
npm install
npm run dev
```

Optional backend:

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt
.venv/bin/python -m uvicorn backend.main:app --reload
```

If the backend runs on a port other than `8000`, start the frontend with:

```bash
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8001 npm run dev
```
