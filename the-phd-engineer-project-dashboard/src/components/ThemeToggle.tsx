"use client";
import { useEffect, useState } from "react";
import { Moon, Sun } from "lucide-react";

/** Light-default theme toggle; persists to localStorage and stamps [data-theme]. */
export function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem("phd-theme") === "dark";
    setDark(saved);
    document.documentElement.dataset.theme = saved ? "dark" : "light";
  }, []);
  function toggle() {
    const next = !dark;
    setDark(next);
    document.documentElement.dataset.theme = next ? "dark" : "light";
    localStorage.setItem("phd-theme", next ? "dark" : "light");
  }
  return (
    <button className="btn btn-ghost" style={{ width: "100%", justifyContent: "flex-start" }} onClick={toggle}>
      {dark ? <Sun size={17} /> : <Moon size={17} />} {dark ? "Light" : "Dark"} mode
    </button>
  );
}
