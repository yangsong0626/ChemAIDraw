import dynamic from "next/dynamic";

const MoleculeWorkbench = dynamic(
  () => import("../components/MoleculeWorkbench").then((mod) => mod.MoleculeWorkbench),
  {
    ssr: false,
    loading: () => <main className="app-shell">Loading molecule editor...</main>,
  },
);

export default function Home() {
  return <MoleculeWorkbench />;
}
