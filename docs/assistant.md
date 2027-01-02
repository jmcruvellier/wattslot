# Voice assistant

*[Version française](fr/assistant.md) · [User guide](README.md)*

Ask Home Assistant's **Assist** about your energy — *“Why is the washing machine planned at 11 AM?”*, *“How much did the panels produce yesterday?”*, *“Will the battery be full today?”* — with the language model you already use: a local one on your network (Ollama, for instance) or an online service. WattSlot provides the answers through an **MCP server**; the plan itself is always computed without any language model.

**Settings › Assistant** checks the connection and guides you step by step (**Connect Assist step by step**, under *Going further*). The **Assistant** screen is for chatting.

## 1. Connect WattSlot in Home Assistant

In Home Assistant: **Settings › Devices & services › Add integration › Model Context Protocol**, with the address shown in **Settings › Assistant** (**Copy the MCP server address**):

- **As a Home Assistant app**: an address on Home Assistant's internal network, that only Home Assistant can reach.
- **Standalone**: `http://<WattSlot's address>:8100/mcp`, its address on your local network: only Home Assistant (and Open WebUI) call the MCP server, never your browser. WattSlot remembers it the first time you open the page from your local network, and shows it afterwards even from outside; **Change** corrects it.

## 2. Choose the conversation agent

1. Add a conversation agent: the **Ollama** integration (a model on your network) or an online service's integration.
2. Choose a model that can **call tools**, with a context size of at least **8,192 tokens**.
3. In the agent's options, choose WattSlot's MCP server as the **LLM API**, then pick this agent in Assist.

## 3. Paste the advised prompt

**Copy the prompt** in **Settings › Assistant** (step by step) and paste it into the conversation agent's instructions: it tells the model which tool to use for each question and not to invent anything. It exists in the six languages of the app.

**Check** confirms that the MCP server answers.

When WattSlot is updated with new tools, copy the prompt again and replace the one in the agent: an old prompt does not mention them.

## With Open WebUI

[Open WebUI](https://openwebui.com) can use WattSlot's MCP server directly, without going through Assist. Each piece has its own role; keeping them apart is what keeps a small local model reliable:

| Piece | Its role | What you put in it |
|---|---|---|
| **System prompt** of the model | which tool answers which question, and the rules that never bend | the advised prompt, as it is |
| **WattSlot's MCP server**, as a tool | everything that changes: plan, prices, battery, measurements, requests | nothing to write |
| **Skill** (optional) | how to explain an answer | a few short lines |
| **Knowledge** (optional) | what WattSlot is: concepts that do not change | a documentary page |

1. In Open WebUI's administration, add WattSlot's MCP server as a tool server (MCP, streamable HTTP, no sign-in), with the address copied from **Settings › Assistant**.
2. Create a model on top of a base model that can **call tools**, paste the advised prompt as its system prompt, and attach the WattSlot tool server to it.
3. Optionally, attach a skill and a knowledge base (below).

### A skill for explanations

A skill adds guardrails on *how* to explain; it does not repeat which tool to call, which is the prompt's job. Write it in the language your assistant answers in. An example:

```markdown
---
name: wattslot-energy-advisor
description: Improves the explanation of WattSlot's recommendations and avoids conclusions the data does not confirm.
---

# WattSlot Energy Advisor

To explain a WattSlot recommendation:

- use only the reasons confirmed by the returned data;
- do not invent a cause from a situation that merely looks logical;
- tell apart a measurement, a forecast and a recommendation;
- never present a forecast as a certainty;
- if a piece of information is not available, say so without inventing a value;
- never say an action was carried out when no tool confirms it.

Answer in a short, natural and concrete way.
```

### A knowledge base for concepts

A knowledge base answers *“What is WattSlot?”*, not *“What is planned today?”*. Two rules:

- **Facts, not instructions.** A page that tells the model what to do (*“the assistant must look up the tariff”*) made a small model name the tool in its answer instead of calling it. Describe WattSlot; do not address the model.
- **Nothing that changes.** No price, no battery level, no plan of the day, no request: those come from the MCP server, which is the only source for the state of your home.

<details>
<summary>An example page: “How WattSlot works”</summary>

```markdown
# How WattSlot works

WattSlot is an energy planning app for Home Assistant.

## Purpose

WattSlot looks for the best time slots to use the appliances of the home, from the energy data available. Depending on the configuration, the computation can take into account the solar production forecast, the price of electricity and its time ranges, the home battery, the time and energy constraints of the appliances, and the other planned loads.

## Planning

The plan is computed by WattSlot. It holds the recommended time slots of the appliances, and information about the battery. The forecasts it relies on can change during the day.

## Recommendation and control

A WattSlot recommendation describes a suggested time slot. It does not mean the appliance was physically started: WattSlot recommends, and the person, or an automation of theirs, starts the appliance.

## Data

Some data is rather stable: the configuration of the appliances, their constraints, the principles of the optimisation. Other data changes over time: the plan of the day, the state of the battery, the measured consumption, the solar production seen or forecast, the price of electricity, the requests in progress.
```

</details>

### With a small local model, less text works better

These choices come from repeated runs of the same questions with a 4-billion-parameter model on a small machine:

- A longer, more explicit tool description made the model stop calling the tool and invent prices instead.
- Adding the text of a skill at the end of the system prompt is not the same as a real skill, and degraded the choice of tools.
- Questions that mix the knowledge base and the state of the home remain hard for such a model; more prompt text did not help.

Change one thing at a time, and ask the same question several times before you conclude: these models do not always answer the same way.

## Example questions

In standalone mode, chatting with Home Assistant's agents is off by default (`WATTSLOT_HOME_ASSISTANT_CHAT`, see [Installation](installation.md)); Open WebUI models stay available.

The conversation card of the **Assistant** screen suggests questions, by theme, as long as the conversation is empty; a click puts one in the input box, where you can change it (another appliance, another day) before sending it.

| Theme | Questions | What answers |
|---|---|---|
| Today | *What should I do today?* · *Which appliance should I start next?* · *Why is the washing machine planned at 11 AM?* · *What is powering the home right now?* · *How much will today cost me?* | the plan of the day, its cost and the next appliance, with its other possible start times; the readings of the moment |
| Tomorrow and the week | *How much will the panels produce tomorrow?* · *Which day of the week will be the sunniest?* · *When are the off-peak hours tomorrow?* · *Will it rain tomorrow?* · *How cold will it be tonight?* · *What is the weather this weekend?* · *Weather for the next days?* | the forecast, the next days, the tariff (prices hour by hour, off-peak hours, color of the day); with a weather entity chosen in **Settings › Calculation**, its weather, lowest and highest temperatures and rain, hour by hour today and tomorrow, and the coldest hour of the following night |
| Measurements | *How much did the panels produce yesterday?* · *Did the dishwasher start on time?* | the measured energy of a day, by appliance; what each appliance did compared with the plan |
| Over a week or a month | *How much did the panels produce this month?* · *How many cycles did the washing machine run last month?* · *Which appliance used the most in October?* | the measured energy of this week, last week, this month, last month or a named month, by appliance, and the number of cycles of each appliance; hourly measurements are kept 15 months by default |
| Requests and status | *Run the dishwasher at the best time before tomorrow evening.* · *Run the dishwasher so that it is finished before noon tomorrow.* · *What are my pending requests?* · *Is anything wrong?* | your requests, the problems of the app |

## What the assistant can and cannot do

- **It reads**: the plan of a day, its cost and its explanations, the week, the measurements, the forecast, the tariff, your requests, your home and its problems. With several batteries, it knows the charge and the reserve of each one; in a three-phase home, the phase of each placed appliance and of each battery, what your meter counts and the limit of each phase.
- **It does one thing on its own**: file a request (*“Run the dishwasher at the best time before tomorrow evening”*), after confirming it with you. WattSlot enforces it: the first call only returns the question to ask you, and the request is filed only when the assistant calls again to confirm, within ten minutes of that question. If the appliance already has a pending request, the question says so and the new request adds one more cycle for it.
- **It never** starts a computation, changes a setting or controls a device. When it says an appliance started, it is a start WattSlot has seen, not one it ordered: asked whether WattSlot started the appliance, it answers that WattSlot only recommends.

## The assistant panel

**Assistant** opens a panel on any screen; the button is at the top, between “Data up to date” and “Settings”. On a wide window (from 1430 px), the panel sits beside the page, which narrows to make room; on a smaller one it covers part of it. It knows which screen, day or device you are looking at; this context, sent with the main figures of that screen, is written above the question and can be removed.

- **It only reads.** From this panel, it files no request and changes no setting; use **Run a device** for a request. A Home Assistant agent also keeps the rights you gave it in Home Assistant.
- **With Open WebUI**, the answer appears as it is written and can be stopped. **With a Home Assistant agent**, it arrives in one piece, and closing the wait does not stop the agent.
- **The figures come from WattSlot, not from the model.** When a question is about an energy, a cost, cycles, the powers right now, or the plan and the weather of today or tomorrow, WattSlot recognises the appliance and the period and reads its own screens. If the question asks for nothing more than these figures, WattSlot writes the answer itself, with its period and what is missing: no model rewrites it, and “Figures from WattSlot” is shown under it. If it asks for more (“is that normal?”), the figures are joined to the question for the model. “And last month?”, “and their consumption?” keep the appliance, the figure or the period you were talking about; when nothing says which figure you mean, WattSlot asks. This holds for the panel and the **Assistant** screen, with Home Assistant as with Open WebUI; a question asked directly in Assist or in Open WebUI goes through the tools.
- **On the keyboard**: Enter sends, Shift+Enter starts a new line. As you type, the end of a known question can show in grey: Tab accepts it without sending, Escape hides it, Enter only sends what you wrote. On a phone, a **Complete** button accepts it, and Enter starts a new line; a computer with a touch screen keeps the keyboard behaviour. These endings come from a list inside the application: nothing is sent while you type.
- **By voice**: touch the microphone, speak for up to 30 seconds, then touch **✓** (**✕** cancels). The sound becomes text, which is added to the input box: read it, then send it yourself. The first time, WattSlot says which engine receives the sound. The button only shows when it can work: browsers open the microphone only over **https**, and a speech engine is needed. In **Settings › Assistant › Who transcribes your voice**, choose Home Assistant (the speech-to-text of your preferred assistant, under **Settings › Voice assistants** in Home Assistant) or, once it is set up, Open WebUI (the engine in its audio settings). This choice is separate from who answers, and kept on each device. WattSlot never switches from one to the other by itself. Otherwise, the dictation of your keyboard works everywhere.
- **After an answer**, up to three next questions are offered. A click puts one in the input box, where you can change it before sending.
- **Conversations stay in your browser**: the server does not keep them, they are in no backup, and your other devices do not see them. Closing the panel, changing screen or going full screen loses nothing. You can delete them one by one or all at once.
- The agent, the connection and its check are in **Settings › Assistant**; the panel writes at the top, then under each answer, who answers: Home Assistant Assist or Open WebUI. If the chosen one does not answer, the panel says so and never switches to another by itself.

## Tips

- Small local models answer well with the advised prompt; if answers go wrong, check that the prompt is pasted and the context size is large enough.
- **Security**: Home Assistant's MCP integration has no other sign-in than OAuth, which WattSlot does not offer: the MCP server is therefore protected like the app itself (only Home Assistant can reach it as an app; local network only in standalone mode).
