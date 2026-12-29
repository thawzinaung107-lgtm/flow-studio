import { createFileRoute, Link } from "@tanstack/react-router";
import { ResourcePage } from "@/components/resource-page";

export const Route = createFileRoute("/data-use")({
  head: () => ({
    meta: [
      { title: "Data use · Scene Flow" },
      {
        name: "description",
        content:
          "See where drafts, saved prompts, reference images, generation jobs and payment records go.",
      },
    ],
  }),
  component: DataUse,
});

function DataUse() {
  return (
    <ResourcePage title="How Scene Flow uses your data">
      <section>
        <h2>On this browser</h2>
        <p>
          Studio keeps your draft and presets in browser storage. The draft can remain visible after
          you sign out. On a shared device, clear the prompt and remove private details before
          leaving. Clearing site data removes local drafts and presets and can sign you out.
        </p>
      </section>
      <section>
        <h2>In your account</h2>
        <p>
          Scene Flow uses your email for sign-in and password recovery. When you save a prompt, its
          title, text and type are stored with your account. You can edit or delete it in{" "}
          <Link to="/prompts">Prompts</Link>. Submitted jobs have separate records in Queue.
        </p>
      </section>
      <section>
        <h2>When you create an image or video</h2>
        <p>
          Enhance builds its preview in your browser. If you attach images while signed in, Studio
          uploads them before submission. When a job runs, the service processing your job receives
          your prompt, supported settings and any reference images that job needs. Scene Flow keeps
          the job status, credit cost and results for your queue and library.
        </p>
      </section>
      <section>
        <h2>When you submit payment proof</h2>
        <p>
          Scene Flow stores your order and receipt privately and compares file fingerprints to
          detect repeat uploads. An operator checks your receipt against the transfer record before
          adding credits. Upload your receipt in <Link to="/credits">Credits</Link> and leave out
          unrelated personal information.
        </p>
      </section>
    </ResourcePage>
  );
}
