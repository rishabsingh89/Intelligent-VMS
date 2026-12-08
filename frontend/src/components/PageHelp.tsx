const guides: Record<string, { title: string; steps: string[] }> = {
  dashboard: { title: "Start here / Yahan se shuru karein", steps: ["Live Cameras: abhi ka video dekhein.", "Saved Videos: purani recording dekhein.", "Camera Alerts: nayi warning check karein."] },
  cameras: { title: "Watch a camera / Camera kaise dekhein", steps: ["Camera ka naam ya location chunein. All Cameras se sab dobara dikhenge.", "Offline dikhe toh camera ka power aur network check karein.", "Tile ko drag karke uski jagah badlein. Fullscreen se video bada dikhega."] },
  management: { title: "Add a camera / Camera kaise jodein", steps: ["Add Camera dabayein, phir pehchanne layak naam aur location likhein.", "Camera Link apne technician se lein, phir Save Camera dabayein.", "Save karte hi camera connect hona shuru hoga."] },
  recordings: { title: "Watch saved video / Purana video kaise dekhein", steps: ["Camera, naam ya date/time se recording dhoondhein. Search sab saved recordings mein hoti hai.", "Play se video khulega. Taiyar ho rahe video ke liye View status dabayein.", "Purane videos ke liye Next dabayein. Clear all filters se saare filters hat jayenge."] },
  alerts: { title: "Check warnings / Warning kaise check karein", steps: ["Warning padhein aur us camera ka video check karein.", "Check karne ke baad Mark Checked dabayein (agar permission hai). Isse camera ki problem apne aap fix nahi hoti."] },
  analytics: { title: "Automatic alerts", steps: ["Camera ke liye automatic detection on ya off karein.", "Feature unavailable ho toh administrator se sampark karein."] },
  system: { title: "System status", steps: ["Yahan computer ki memory, processor aur disk ki condition dikhti hai.", "Warning aaye toh administrator ko batayein."] },
  storage: { title: "Recording storage", steps: ["Free space se recordings ke liye bachi jagah dekhein.", "Super administrator: Test active storage se write/read check karein.", "Connect / Change Storage se disk ya NAS ka server setup dekhein. Purani recordings copy karke server restart karein."] },
  users: { title: "User accounts", steps: ["Har vyakti ke liye alag account rakhein.", "Role se decide hota hai ki user kya dekh ya badal sakta hai."] },
  roles: { title: "User permissions", steps: ["Har role ke neeche uski allowed actions dekhein. Permission changes ke liye administrator se sampark karein."] },
  audit: { title: "Account activity", steps: ["Yahan login aur account actions ka record dekhein. Unknown activity administrator ko batayein."] },
  settings: { title: "Make the screen easier to use", steps: ["Extra large buttons on karein agar text ya buttons chhote lagte hain.", "Dark camera background se video dekhte waqt glare kam hoga."] },
};

export default function PageHelp({ page }: { page: string }) {
  const guide = guides[page];
  if (!guide) return null;
  return <details className="page-help" key={page}>
    <summary>How to use this screen / Kaise use karein</summary>
    <div><strong>{guide.title}</strong><ol>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol></div>
  </details>;
}
