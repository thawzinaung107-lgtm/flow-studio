import { createFileRoute, Link } from "@tanstack/react-router";
import { ResourcePage } from "@/components/resource-page";

export const Route = createFileRoute("/guide")({
  head: () => ({
    meta: [
      { title: "How to use Scene Flow" },
      {
        name: "description",
        content:
          "Try a prompt, pick a model, check the cost and find your finished images and videos.",
      },
    ],
  }),
  component: Guide,
});

function Guide() {
  return (
    <ResourcePage title="How to use Scene Flow">
      <section>
        <h2>1. Start with a scene</h2>
        <p>
          Choose an example in <Link to="/">Studio</Link> to replace your current draft, or describe
          your own scene in English or Burmese. Include a subject, a setting and the light. For
          video, describe what moves.
        </p>
      </section>
      <section>
        <h2>2. Choose a model</h2>
        <p>
          Open the model selector beside the arrow. Choose image or video, then check the available
          shapes and number of outputs. For more control, select Advanced and open Direction. These
          choices add instructions to your prompt.
        </p>
      </section>
      <section>
        <h2>3. Preview and confirm</h2>
        <p>
          Use the sparkle button to preview an enhanced prompt. Select Apply to keep the edit or
          Cancel to leave your draft as it was. Sign in and select the arrow to review the model,
          prompt and total credits before submitting.
        </p>
      </section>
      <section>
        <h2>4. Find your results</h2>
        <p>
          Track each job in <Link to="/queue">Queue</Link>. Open <Link to="/library">Library</Link>{" "}
          to see completed images and videos. Use the bookmark button in Studio to save a single
          prompt for later in <Link to="/prompts">Prompts</Link>.
        </p>
      </section>
    </ResourcePage>
  );
}
