import { Button } from "@/components/ui/button";
import { Eye } from "lucide-react";
export function MobileActionBar({ onPreview, onPrimary, label }: { onPreview: () => void; onPrimary: () => void; label: string }) { return <div className="fixed inset-x-0 bottom-0 z-30 flex gap-2 border-t border-[#1e232c] bg-[#0b0d10]/95 p-2 backdrop-blur md:hidden"><Button size="icon" variant="outline" aria-label="Preview" onClick={onPreview}><Eye /></Button><Button className="flex-1" onClick={onPrimary}>{label}</Button></div>; }
