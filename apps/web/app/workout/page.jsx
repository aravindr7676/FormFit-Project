import { Suspense } from "react";
import WorkoutClient from "./WorkoutClient";

export default function WorkoutPage() {
  return (
    <Suspense fallback={<div className="p-4">Loading workout...</div>}>
      <WorkoutClient />
    </Suspense>
  );
}
