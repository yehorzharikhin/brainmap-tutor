import type { VisualKind } from './schema';

/** Which kind fits which trait of a concept (SPEC §9.3); also shown in Settings → Visuals. */
export const VISUAL_USES: Record<VisualKind, string> = {
  explorable: 'a model or formula with parameters (compound interest, Bayes, an RC circuit, Kelly)',
  'plot-lab': 'functions, families of curves, parametric curves, vector fields and phase portraits, surfaces from above',
  stepper: 'an algorithm or process run line by line (DP tables, recursion, a protocol, a proof step by step)',
  'system-flow': 'something flowing through components with limits: memory hierarchies, networks, pipelines, supply chains',
  'memory-layout': 'bytes and addresses: struct padding, cache lines, false sharing, AoS vs SoA, page tables, ring buffers',
  'scene-3d': 'geometry in space: rotations, frames and kinematic chains, vectors, lattices, orbits',
  graph: 'graphs, trees and state machines, with traversal steps',
  array: 'sorting, searching, two pointers, sliding windows, stacks and queues',
  'state-machine': 'states and transitions run on an input: protocols, parsers and regexes, TCP, traffic lights, UI flows',
  timeline: 'work over time in lanes: CPU pipelines and hazards, scheduling, concurrency and overlap, project plans',
  'sim-sandbox': 'many bodies following simple rules: gravity and orbits, springs, diffusion, flocking, epidemics, markets',
  'zoom-stack': 'a system seen at nested scales: computer to transistor, body to cell, economy to firm, network to packet',
  'mini-lab': 'a hands-on lab on a plane, larger than the others: the learner drags points and watches quantities follow (vectors, dot product and projection, geometry, a line fitted by hand, a transformation, a minimum found by eye)',
  'concept-map': 'the big picture of a topic before its details: the general idea, the general case beneath it, then where it is applied (a session\'s opening, or a return to the whole after a detail)',
  contrast: 'two ideas learners mix up, side by side in the same words, with the rows that differ marked and a few "which one is this?" cases (P(A|B) vs P(B|A), TCP vs UDP, a page fault vs a TLB miss); also to rephrase when the learner confuses them',
  derivation: 'a derivation or algebraic argument one line at a time, the same quantity coloured alike from line to line, each line with its reason (the general case before examples)',
  'computation-graph': 'a calculation as connected operations, values forward and gradients back: backpropagation, the chain rule, a neuron, autodiff, a loss through a network',
  transform: 'a matrix or map acting on the plane: linear transformations, the determinant as area, eigenvectors and eigenvalues, rotations, shears, complex functions',
  'distribution-lab': 'probability you can sample: a distribution and its histogram, the central limit theorem, a p-value as a tail area, base rates and a test as a grid of people (Bayes)',
  'matrix-view': 'matrices as grids of numbers and colour: a matrix product cell by cell, attention weights in a transformer (scores, softmax by row, temperature), a dynamic programming table filled from the cells it depends on, a confusion or correlation matrix',
  phasor: 'rotating circles that add up to a wave: Fourier series and the frequency content of a signal, an oscillation or wave as a rotating phasor, AC voltages and currents with their phase, a complex exponential, epicycles that draw a closed shape',
  composite: 'two or three linked panels when the idea is the connection: code stepping and the memory it touches, a formula and its plot',
  explorer: 'a whole concept as one large guided system, in three to seven stages that build on each other (how a CPU runs an instruction, gradient descent from a slope to a trained line, a transaction from request to commit); for when the learner wants the big picture, or asks to see all of it',
};

export const VISUAL_LABELS: Record<VisualKind, string> = {
  explorable: 'Explorable model',
  'plot-lab': 'Plot lab',
  stepper: 'Stepper',
  'system-flow': 'System flow',
  'memory-layout': 'Memory layout',
  'scene-3d': '3D scene',
  graph: 'Graph',
  array: 'Array',
  'state-machine': 'State machine',
  timeline: 'Timeline',
  'sim-sandbox': 'Simulation',
  'zoom-stack': 'Zoom stack',
  'mini-lab': 'Mini-lab',
  'concept-map': 'Concept map',
  contrast: 'Contrast',
  derivation: 'Derivation',
  'computation-graph': 'Computation graph',
  transform: 'Transform',
  'distribution-lab': 'Distribution lab',
  'matrix-view': 'Matrix view',
  phasor: 'Phasor',
  composite: 'Linked panels',
  explorer: 'Concept explorer',
};

/**
 * The prompt text that teaches any model the format; kept next to the schema
 * so they cannot drift. Formulas are plain arithmetic over declared names.
 */
export const VISUAL_PROMPT = `## Visuals

Use a visual only where it genuinely helps the learner understand: structure, motion, flow, geometry or parameters that words carry poorly. Never decorate, never add one to fill a reply, and do not draw what a sentence says as well; most replies need none. When it helps, weave it into the explanation at the point it explains: write one fenced block with the language \`visual\` holding one JSON object, then build on it (1-3 "try" prompts that make the learner act and predict, or a question that needs the picture). The app draws it in its own style and makes it interactive; never draw with text art. How many a reply may carry depends on the learning mode (below); in every mode pick each kind for what it shows (often a small one: an array, a plot, a graph), not the biggest kind. Do not repeat what the visual shows in prose.

Pick the kind from the concept:
${(Object.keys(VISUAL_USES) as VisualKind[]).map((k) => `- ${k}: ${VISUAL_USES[k]}`).join('\n')}

Formulas (fn, expr, rate, capacity, coordinates) are arithmetic over the names the spec declares: + - * / ^ %, comparisons < <= > >= == != and && || (each gives 1 or 0), sin cos tan asin acos atan atan2 sinh cosh tanh exp ln log log10 log2 sqrt abs min max floor ceil round sign hypot pow clamp step if(c,a,b), pi, e, tau. Write x*y, not xy. A slider {"id":"r","label":"Rate","min":0,"max":0.2,"step":0.01,"value":0.05,"unit":"/yr"} makes r usable in formulas.

Shapes (optional fields can be left out):
- explorable: {"kind":"explorable","title":"…","params":[slider…],"toggles":[{"id":"monthly","label":"Monthly","value":false}],"derived":[{"id":"n","expr":"if(monthly,12,1)"}],"readouts":[{"label":"After 10 years","expr":"P*(1+r/n)^(n*10)","unit":"$","digits":0}],"chart":{"x":{"label":"years","min":0,"max":30},"series":[{"label":"balance","fn":"P*(1+r/n)^(n*x)"}],"marks":[{"x":10,"y":"P*(1+r/n)^(n*10)","label":"now"}]},"try":["Double r: does the balance double?"]}
- plot-lab: {"kind":"plot-lab","x":{"label":"x","min":-3,"max":3},"y":{"min":-2,"max":2},"params":[slider…],"series":[{"label":"f","fn":"a*sin(x)"},{"points":[[0,1],[1,2]]},{"parametric":{"x":"cos(t)","y":"sin(t)","t":[0,6.283]}}],"field":{"dx":"y","dy":"-x"},"heat":{"fn":"x^2+y^2"},"marks":[{"x":0,"y":0,"label":"origin"}]}. The learner can pan, zoom and trace.
- stepper: {"kind":"stepper","code":{"lang":"python","lines":["for i in range(n):","  s += a[i]"]},"vars":{"s":0},"items":[3,1,4],"table":{"rows":["0","1"],"cols":["0","1"],"cells":[[0,null],[null,null]]},"frames":[{"line":1,"vars":{"i":0},"highlight":[0],"caption":"…"},{"line":2,"vars":{"s":3},"set":[[0,1,3]],"mark":[[0,1]],"out":"s=3"}]}. Use items (array panel) or table (grid panel) or neither; a frame lists only what changes.
- system-flow: {"kind":"system-flow","unit":"GB/s","latencyUnit":"ns","params":[slider…],"groups":[{"id":"gpu","label":"GPU"}],"nodes":[{"id":"hbm","label":"HBM","note":"80 GB","group":"gpu"},{"id":"l2","label":"L2"},{"id":"sm","label":"SMs"}],"links":[{"from":"hbm","to":"l2","capacity":"bw","latency":400},{"from":"l2","to":"sm","capacity":5000,"latency":200}],"flows":[{"label":"loads","path":["hbm","l2","sm"],"rate":"demand"}]}. The app computes throughput and marks the bottleneck; give real capacities so it can.
- memory-layout: {"kind":"memory-layout","rowBytes":16,"lineBytes":64,"layouts":[{"name":"as declared","fields":[{"name":"a","type":"char","size":1},{"name":"b","type":"int","size":4},{"name":"c","type":"char","size":1}]},{"name":"reordered","fields":[{"name":"b","size":4},{"name":"a","size":1},{"name":"c","size":1}]}],"accesses":[{"field":"b","by":"core0","write":true},{"field":"c","by":"core1","write":true,"caption":"same line: false sharing"}],"cacheLines":8}. Padding is computed C-style unless every field has an offset; "repeat":N lays out an array of N structs (index picks one), "count" makes an array field.
- scene-3d: {"kind":"scene-3d","params":[slider…],"camera":{"yaw":35,"pitch":25},"objects":[{"id":"arm1","type":"segment","at":[0,0,0],"to":[1,0,0],"rotate":{"axis":[0,0,1],"angle":"a1"}},{"id":"arm2","type":"segment","parent":"arm1","translate":[1,0,0],"rotate":{"axis":[0,0,1],"angle":"a2"},"at":[0,0,0],"to":[0.8,0,0],"style":"accent"},{"type":"vector","at":[0,0,0],"to":[0,0,1],"label":"z"},{"type":"box","at":[0,0,0],"size":[1,1,1]},{"type":"face","points":[[0,0,0],[1,0,0],[0,1,0]]},{"type":"sphere","at":[2,0,0],"radius":0.3}]}. z is up; angles in degrees; a child moves in its parent's frame.
- graph: {"kind":"graph","directed":false,"nodes":[{"id":"A"},{"id":"B"}],"edges":[{"from":"A","to":"B","label":"3"}],"start":{"active":["A"]},"steps":[{"caption":"…","active":["B"],"visited":["A"],"edges":[["A","B"]],"labels":{"B":"d=3"}}]}. Up to 40 nodes; omit x/y unless the layout matters.
- array: {"kind":"array","items":[5,2,8,1],"start":{"pointers":[{"label":"i","index":0}]},"steps":[{"caption":"…","items":[2,5,8,1],"highlight":[0,1],"done":[3],"pointers":[{"label":"i","index":1}]}]}.
- state-machine: {"kind":"state-machine","states":[{"id":"q0","accept":true},{"id":"q1"}],"start":"q0","transitions":[{"from":"q0","to":"q1","on":"1"},{"from":"q1","to":"q0","on":"1"},{"from":"q0","to":"q0","on":"0"}],"input":["1","0","1"]}. One step per input symbol; "on" may list symbols "a,b" or name an event and its action ("rcv SYN / send ACK"). Mark states "accept" only for a recogniser (accepted or rejected input), never for emphasis.
- timeline: {"kind":"timeline","unit":"cycle","lanes":[{"id":"IF"},{"id":"ID"},{"id":"EX"}],"spans":[{"lane":"IF","start":0,"end":1,"label":"add"},{"lane":"EX","start":3,"end":4,"label":"stall","tone":"stall"}],"marks":[{"at":3,"label":"hazard"}],"cursor":true}. tone: normal, accent (at most one span: the thing to look at), stall, muted; cursor steps through the units.
- sim-sandbox: {"kind":"sim-sandbox","params":[slider…],"count":30,"init":{"x":"5+3*cos(tau*i/n)","y":"5+3*sin(tau*i/n)","vx":"-sin(tau*i/n)","vy":"cos(tau*i/n)"},"rules":{"ax":"-g*(x-cx)","ay":"-g*(y-cy)"},"dt":0.05,"bounds":{"w":10,"h":10,"edge":"bounce"},"trail":true}. Rules see x y vx vy i n t cx cy and the sliders; rnd(i) gives a fixed random number per body. The learner plays, pauses and resets.
- zoom-stack: {"kind":"zoom-stack","levels":[{"label":"Computer","parts":[{"label":"CPU"},{"label":"Memory"}],"focus":0},{"label":"CPU","parts":[{"label":"Core","note":"runs one thread"},{"label":"Cache"}],"focus":0},{"label":"Core","caption":"…","parts":[{"label":"ALU"},{"label":"Registers"}]}]}. focus names the part the next level opens.
- mini-lab: {"kind":"mini-lab","title":"…","view":{"x":[-6,6],"y":[-4,4]},"points":[{"id":"a","x":3,"y":1,"label":"a"},{"id":"b","x":1,"y":3,"label":"b"}],"derived":[{"id":"dot","expr":"ax*bx+ay*by"}],"shapes":[{"type":"vector","from":[0,0],"to":"a"},{"type":"vector","from":[0,0],"to":"b"},{"type":"segment","from":"a","to":["dot/(bx*bx+by*by)*bx","dot/(bx*bx+by*by)*by"],"dashed":true},{"type":"point","at":["dot/(bx*bx+by*by)*bx","dot/(bx*bx+by*by)*by"],"label":"projection"}],"readouts":[{"label":"a · b","expr":"dot","digits":2}],"goal":{"label":"Make a and b perpendicular","expr":"0.1-abs(dot)"},"try":["Drag b until a · b is zero: what angle is that?"]}. The learner drags the points (1 to 6, each one lowercase letter; optional "lock":"x" or "y" keeps one coordinate fixed, "snap":0.5 rounds). Formulas see point a as ax and ay, plus sliders and derived names. Shapes: segment, vector (an arrow), line (through two places), circle (center, r), polygon (points), curve (fn: y from x), point (a computed place). A place is a point's letter or [x formula, y formula]. goal.expr is reached when above zero. Use it when doing beats watching, and give it a goal.
- concept-map: {"kind":"concept-map","title":"…","root":{"label":"Updating beliefs with evidence","note":"…"},"nodes":[{"id":"bayes","parent":"root","label":"Bayes' rule","rel":"formalised by"},{"id":"prior","parent":"bayes","label":"Prior"},{"id":"lik","parent":"bayes","label":"Likelihood"},{"id":"apps","parent":"root","label":"Where it is used"},{"id":"test","parent":"apps","label":"A medical test","example":true}],"links":[{"from":"test","to":"lik","label":"needs"}],"here":"lik","done":["prior"]}. The root's children are the big branches (at most 4), each with up to 5 children, three levels at most, 18 nodes in all; labels short (a few words); "rel" reads parent → child as a phrase; leaves that are concrete cases have "example": true. Draw it first in a learning session, before the details.
- contrast: {"kind":"contrast","title":"…","a":{"label":"Sensitivity","tex":"P(+\\\\mid D)"},"b":{"label":"What the patient wants","tex":"P(D\\\\mid +)"},"rows":[{"aspect":"Given","a":"the disease","b":"a positive test"},{"aspect":"Depends on base rate","a":"no","b":"yes","key":true}],"trap":"Reading P(+|D) = 0.99 as a 99% chance of being ill.","takeaway":"…","check":[{"case":"Chance a mail flagged as spam is spam","answer":"b","why":"…"}]}. Describe both sides in the same words, one differing term per row; mark the rows that are the real difference "key"; 2 to 5 check cases with answer "a", "b" or "both". Each side may carry a small "picture": a full spec of another kind.
- derivation: {"kind":"derivation","title":"…","keys":{"a":"the joint probability","b":"the conditional"},"steps":[{"tex":"\\\\hl{a}{P(A\\\\cap B)} = \\\\hl{b}{P(A\\\\mid B)}\\\\,P(B)"},{"tex":"\\\\hl{a}{P(A\\\\cap B)} = P(B\\\\mid A)\\\\,P(A)","why":"the same joint, the other order"},{"tex":"\\\\hl{b}{P(A\\\\mid B)} = \\\\frac{P(B\\\\mid A)\\\\,P(A)}{P(B)}","why":"divide both sides by P(B)","ask":{"q":"What do we divide by?","choices":["P(A)","P(B)"],"answer":1}}]}. One equation per line (LaTeX, short enough for a reading column); \\\\hl{key}{…} with keys a to d marks the same quantity in every line where it appears, even when its form changes; each line after the first has its "why"; "ask" lets the learner predict the line first.
- computation-graph: {"kind":"computation-graph","title":"…","params":[{"id":"x","min":-3,"max":3,"value":-2},{"id":"y","min":-3,"max":6,"value":5},{"id":"z","min":-5,"max":3,"value":-4}],"nodes":[{"id":"x","op":"input","param":"x"},{"id":"y","op":"input","param":"y"},{"id":"z","op":"input","param":"z"},{"id":"q","op":"add","of":["x","y"]},{"id":"f","op":"mul","of":["q","z"]}],"output":"f","notes":{"q":"…"}}. op is input (a "param" slider or a "value"), const ("value"), add, sub, mul, div, pow, max (two inputs in "of"), neg, exp, ln, tanh, relu, sigmoid, square (one), or fn ("expr" in a, b, c and "d": one derivative per input in a, b, c, out). Up to 16 nodes; never write values or gradients: the app computes them, steps forward then back, and says each gate's rule.
- transform: {"kind":"transform","title":"…","params":[{"id":"k","min":-2,"max":2,"step":0.1,"value":1}],"matrix":[[1,"k"],[0,1]],"show":{"basis":true,"square":true,"eigen":true,"det":true},"vectors":[{"x":1,"y":2,"label":"v"}]}. "matrix" rows (numbers or formulas over the sliders) or instead "map":{"x":"x*x-y*y","y":"2*x*y"} with "grid":"polar"; the learner plays t from identity to the transform; "iterate": 8 draws v, Mv, M²v…; "interp":"rotate" for rotations. The app computes the determinant and the eigen-directions.
- distribution-lab: {"kind":"distribution-lab","title":"…","mode":"clt","dist":{"type":"exponential","rate":1},"params":[{"id":"n","min":1,"max":30,"step":1,"value":5}],"n":"n"}. mode sample (a histogram builds up against the density; "alt": a second distribution beside it), clt (each draw a mean of "n"), tail ("tail":{"side":"two","at":1.96}: the area and its chance), icons ("icons":{"total":1000,"prior":0.01,"hit":0.9,"falseAlarm":0.09,"labels":["has it","tests positive"]}). dist types: normal (mu, sigma), uniform (a, b), exponential (rate), binomial (n, p), poisson (rate), bernoulli (p), custom (pdf in x, support). Keep slider labels short (a symbol or a word or two). The app samples, bins and computes every chance.
- matrix-view: {"kind":"matrix-view","title":"…","params":[{"id":"T","label":"Temperature","min":0.2,"max":3,"step":0.1,"value":1}],"matrices":[{"id":"S","label":"Scores","rows":[["2/T","0.5/T"],["0.1/T","1.5/T"]],"rowLabels":["the","cat"],"colLabels":["the","cat"],"scale":"seq","show":"both"}],"op":{"type":"softmax-rows","a":"S","label":"Attention weights"}}. Up to 3 matrices; each cell a number or a formula over the sliders and i, j (its 0-based row and column). op: matmul (a times b), softmax-rows, scale (by a factor "by", default 1/√columns), transpose; the app computes the result and steps through it (a product cell by cell with the sum written out; a softmax raw, exp, divided by the row sum). With no op, "steps":[{"light":{"m":"D","cells":[[2,3],[1,3],[2,2]]},"note":"…"}] light a cell (first) and the cells it reads, or "rows"/"cols"; "m":"result" is the op's result. scale: seq for weights and counts, div for signed values (zero blank), none; show: values, color or both. Numbers up to 12×12; up to 24×24 as colour. Labels short (8 characters show); never the shape in a label (the app writes it).
- phasor: {"kind":"phasor","title":"…","params":[{"id":"N","label":"Terms","min":1,"max":12,"step":1,"value":3}],"series":{"k":{"from":1,"to":"2*N-1","step":2},"amp":"4/(pi*k)","freq":"k"},"view":"wave","target":"if(t%1<0.5,1,-1)"}. Exactly one of: "series" (amp, freq and "phase" in degrees, as formulas in k and the sliders; at most 40 terms), "phasors":[{"freq":1,"amp":1,"phase":0,"label":"V"}] (up to 12, phase in degrees), or "points":[[x,y],…] (a closed drawing, y up, up to 64 points: the app takes its Fourier series and gives a slider for how many circles). view: wave (the circles and the trace of their sum), path (circles drawing in 2D), both. Frequency 1 turns once per period; "target" is a formula in t (one period is t from 0 to 1), drawn as a faint ghost; "show":{"components":true} draws each term's own wave.
- composite: {"kind":"composite","params":[shared slider…],"panels":[{"kind":"stepper",…},{"kind":"memory-layout",…}]}. Panels are full specs of other kinds; the shared sliders feed every panel's formulas (do not repeat them in a panel) and one player steps every stepped panel together, so give their steps the same meaning (frame k of the code = access k). Panels stack; \"layout\":\"row\" puts two small ones (a plot, a short machine) side by side. Use a composite only when the connection is the point; otherwise draw one visual.
- explorer: {"kind":"explorer","title":"…","params":[shared slider…],"stages":[{"title":"The slope","text":"Two or three sentences: what this stage shows and what to look at.","task":"One thing to do here.","panel":{"kind":"plot-lab",…}},{"title":"One step","text":"…","panel":{"kind":"mini-lab",…}},{"title":"Many steps","text":"…","panel":{"kind":"stepper",…}}]}. Three to seven stages, each panel a full spec of another kind (not a composite), each stage adding one idea to the one before; the shared sliders feed every stage's formulas (do not repeat them in a panel), so a value the learner sets early is the one they see later. It is large and takes a while to go through: use it rarely, when the whole of a concept is the point; for one idea, draw one visual.

Every kind takes "title", "caption" and "try", and "style": "sketch" for a first, rough, hand-drawn picture of an idea (no exact values to read); leave it out (precise) when values, positions or code matter. A composite may mix: a sketch panel beside a precise one. Keep labels short. If the app reports that a visual could not be drawn, fix that spec next time.`;

// ----- S-73: the lean form, a compact overview always and the details on demand -----

const SHAPES_HEADER = '\nShapes (optional fields can be left out):\n';
const EVERY_KIND = '\nEvery kind takes';
const [promptHead = '', promptRest = ''] = VISUAL_PROMPT.split(SHAPES_HEADER);
const everyAt = promptRest.indexOf(EVERY_KIND);

/** The JSON shape line of each kind, as written in `VISUAL_PROMPT`. */
export const VISUAL_SHAPES = Object.fromEntries(
  promptRest
    .slice(0, everyAt)
    .split('\n')
    .filter((line) => line.startsWith('- '))
    .map((line) => {
      const at = line.indexOf(': ');
      return [line.slice(2, at), line.slice(at + 2)];
    }),
) as Record<VisualKind, string>;

/**
 * The visuals prompt without the shapes (about a third of the size): which
 * kind fits what, the formula rules, the shared fields. The shapes of the
 * kinds that suit a topic travel in that thread's context (`visualShapes`).
 */
export const VISUAL_PROMPT_LEAN = `${promptHead}\n${promptRest.slice(everyAt + 1)}\n\nThe context gives the JSON shapes of the kinds that suit this topic. Prefer those; for another kind, write only the fields its line above implies, and the app tells you if it could not draw it.`;

/**
 * What in a topic calls for a kind: words and phrases, plurals and -ing forms folded. The picker used to count the
 * words a topic shares with the kinds' descriptions above; those are prose, so "with", "from" and "that" decided
 * most picks (binary search got a plot, TCP a matrix, a traversal a flow of supplies). The big picture, the contrast
 * and the derivation have none: the tutor's context adds them on its own grounds.
 */
const SUITS: Partial<Record<VisualKind, string>> = {
  explorable:
    'compound interest, transient, transient response, compounding period, continuous compounding, compounding frequency, time value of money, interest rate, kelly, rc circuit, circuit, ohm law, op amp, elasticity, supply and demand, pricing, valuation, discounted cash flow, present value, inflation, mortgage, loan, saving, retirement, budget, break even, unit economics, growth rate, exponential growth, half life, decay, dose, amdahl, ideal gas, portfolio, option pricing, expected value, bayes, bayesian, tax, exchange rate, rate law, kinetics',
  'plot-lab':
    'graph of a function, graph of function, function and graph, function of one variable, function of several variable, real function, inverse function, rational function, linear function, quadratic function, piecewise function, elementary function, function plot, asymptotic notation, asymptotic growth, growth of function, curve, derivative, differentiation, integral, numerical integration, integration by, limit and continuity, continuity, epsilon delta, calculus, taylor, polynomial, exponential, logarithm, trigonometric, ode, differential equation, phase portrait, vector field, gradient descent, stochastic gradient, projected gradient, conjugate gradient, sgd, convex, convexity, lagrange, kkt, polynomial regression, regression line, regression model, regression analysis, nonlinear regression, polynomial interpolation, linear interpolation, spline interpolation, lagrange interpolation, spline, root finding, newton method, bisection, approximation, parametric curve, parametric equation, parametric plot, saddle, dynamical system, bifurcation, logistic, sigmoid, loss landscape, learning rate, asymptotic, big o, pendulum',
  stepper:
    'algorithm, recursion, recursive, dynamic programming, memoization, backtracking, greedy, divide and conquer, mathematical induction, proof by induction, proof, invariant, interpreter, bytecode, euclid, gcd, sieve, simplex, gaussian elimination, garbage collection, consensus, paxos, raft, two phase commit, handshake, protocol, loop invariant, for loop, call stack, stack frame, fetch decode execute, assembly language, control flow, pseudocode, lambda calculus, turing machine, knapsack, edit distance, longest common subsequence',
  'system-flow':
    'pipeline, bottleneck, throughput, latency, bandwidth, memory hierarchy, cache hierarchy, storage hierarchy, supply chain, load balancing, load balancer, backpressure, stream, message queue, queue, rate limiting, congestion, cdn, etl, ingestion, max flow, min cost flow, network flow, flow network, flow control, data flow, cash flow, heat flow, fluid flow, fluid mechanic, blood flow, power flow, flow rate, heat exchanger, feedback loop, funnel, value chain, logistics, inventory, data loading, cache, caching, pub sub, mapreduce, model serving, inference serving',
  'memory-layout':
    'byte, struct, struct padding, padding byte, alignment padding, memory alignment, data alignment, cache line, false sharing, aos, soa, page table, tlb, huge page, ring buffer, buffer overflow, buffer pool, byte buffer, frame buffer, pointer, allocator, malloc, stack frame, endianness, floating point, bitwise, bit manipulation, bit field, bitmap, two\'s complement, numa, simd, virtual memory, paging, memory layout, object layout, serialization, binary format, data representation, memory management, memory allocation, memory safety, memory model, address space, addressing mode, row store, column store, columnar, garbage collection, cpu register, register allocation',
  'scene-3d':
    'rotation, quaternion, robot kinematic, kinematic model, inverse kinematic, forward kinematic, kinematic chain, rigid body, crystal lattice, bravais lattice, crystal, crystallography, orbit, orbital, 3d, three dimensional, pose, camera model, camera, stereo, epipolar, cross product, torque, angular momentum, coordinate frame, reference frame, manipulator, robot arm, molecular geometry, spherical, solid geometry, slam, point cloud, gyroscope, attitude control, euler angle, homogeneous coordinate, projective geometry, perspective projection, ray tracing, rasterization, vsepr, stereochemistry, chirality, celestial, satellite, magnetic field, electric field',
  graph:
    'graph theory, graph algorithm, graph search, graph traversal, directed graph, undirected graph, weighted graph, graph representation, adjacency list, graph data structure, graph database, planar graph, graph and tree, tree, traversal, bfs, dfs, breadth first, depth first, shortest path, dijkstra, spanning tree, topological sort, topological order, trie, dag, connectivity, connected component, bipartite, clique, graph coloring, eulerian, hamiltonian path, hamiltonian cycle, union find, disjoint set, pagerank, dependency graph, call graph, causal, bayesian network, decision tree, b tree, linked list, binary tree, search tree, syntax tree, knowledge graph, social network, network analysis, centrality, minimum cut, binary heap, min heap, max heap, heap data structure, heap property, heapify, priority queue, phylogenetic, game tree, minimax, markov chain',
  array:
    'array, sort, sorting algorithm, binary search, parametric search, linear search, two pointer, sliding window, stack and queue, monotonic stack, queue, deque, quicksort, mergesort, heapsort, prefix sum, hash table, hash map, linked list, subsequence, substring, subarray, string matching, string algorithm, suffix array, bucket sort, radix sort, counting sort, order statistic, bloom filter, circular buffer, ring buffer, amortized, dynamic array',
  'state-machine':
    'state machine, finite automaton, automaton, dfa, nfa, regex, regular expression, regular language, formal language, context free grammar, lexer, lexical analysis, parser, parsing, tcp, handshake, fsm, turing machine, pushdown, markov chain, hidden markov, state transition, protocol, lifecycle, connection state, retry, circuit breaker, ui flow, user flow, interaction design, traffic light, statechart, state management, reducer, saga, sequential logic, flip flop, latch',
  timeline:
    'cpu pipeline, instruction pipeline, pipelining, pipeline hazard, data hazard, control hazard, scheduling, scheduler, schedule, concurrency, parallelism, thread, lock, mutex, semaphore, race condition, deadlock, transaction, isolation level, snapshot isolation, mvcc, interrupt, context switch, async, event loop, coroutine, logical clock, vector clock, lamport, happens before, linearizability, serializability, timeout, gantt, critical path, project plan, roadmap, milestone, deadline, sprint, history, chronology, timeline, out of order, speculative execution, branch prediction, superscalar, real time, rtos, preemption, sequence diagram, rpc, two phase commit, consensus, replication, heartbeat, cell cycle, circadian',
  'sim-sandbox':
    'gravity, gravitation, orbit, spring mass, mass spring, spring force, hooke law, spring system, spring and damper, diffusion, flocking, swarm, epidemic, sir model, contagion, herd immunity, particle system, particle simulation, particle motion, particle dynamic, n body, elastic collision, conservation of momentum, kinetic theory, ideal gas, brownian motion, random walk, agent based, cellular automaton, game of life, predator, prey, population dynamics, population genetics, genetic drift, emergence, emergent, molecular dynamics, order book, market microstructure, percolation, ising, statistical mechanics, harmonic oscillator, planetary, simulation, evolutionary, natural selection, speciation, fitness landscape, ecology, reaction diffusion',
  'zoom-stack':
    'layer, layered, encapsulation, abstraction, osi, protocol stack, network stack, software stack, tech stack, nested layer, nested structure, transistor, logic gate, organelle, cell, tissue, organ, anatomy, architecture, levels of organization, microarchitecture, datapath, boot, packet, atom, molecule, organism, hardware, system on chip, datacenter, virtualization, container, hypervisor, solar system, nucleus, org structure',
  'mini-lab':
    'vector algebra, vector arithmetic, vector search, vector database, vector similarity, four vector, representation learning, vector operation, geometric vector, euclidean vector, vector and scalar, dot product, projection, geometry, triangle, circle, angle, coordinate, line fitting, least squares, linear regression, conic, ellipse, parabola, cosine similarity, euclidean, unit circle, centroid, convex hull, voronoi, nearest neighbor, k means, support vector, perceptron, decision boundary, bezier, barycentric, inner product, orthogonal, gram schmidt, embedding, linear classifier, logistic regression, pythagorean, trigonometry, free body, force diagram, vector addition, optics, ray diagram, thin lens, snell, complex plane, analytic geometry, linear programming, feasible region',
  'computation-graph':
    'backpropagation, backprop, chain rule, graph capture, graph compiler, artificial neuron, neural network, neural, perceptron, autodiff, automatic differentiation, computation graph, computational graph, exploding gradient, loss function, forward pass, backward pass, activation function, mlp, multilayer, recurrent, rnn, lstm, gru, residual connection, vanishing gradient, expression tree, dataflow graph, logic circuit, arithmetic circuit, boolean circuit, combinational logic, logic gate, adder, deep learning, convolutional network, cnn, training loop',
  transform:
    'linear transformation, linear map, linear operator, transformation, vector space, matrix determinant, determinant of a matrix, cofactor expansion, cofactor, determinant and inverse, eigenvalue, eigenvector, eigendecomposition, diagonalization, svd, singular value, change of basis, orthonormal basis, basis vector, rotation matrix, shear, conformal, complex function, complex analysis, analytic function, cauchy riemann, mobius transformation, jacobian, affine, homography, linear algebra, matrix, pca, principal component, orthogonal matrix, quadratic form, positive definite, spectral theorem, null space, column space, invertible, inverse matrix, linear system, lqr, quadratic regulator, coordinate transformation',
  'distribution-lab':
    'probability, probabilistic method, probability distribution, normal distribution, binomial distribution, distribution function, histogram, central limit, law of large numbers, sampling distribution, random sample, p value, hypothesis test, confidence interval, variance, expected value, bayes, bayesian, base rate, random variable, randomness, random process, random event, random number, random experiment, binomial, poisson, estimator, maximum likelihood, likelihood, bootstrap, monte carlo, statistics, standard deviation, quantile, percentile, a b test, ab test, controlled experiment, randomized experiment, design of experiments, significance, false positive, conditional probability, resampling, importance sampling, mcmc, gibbs sampling, gibbs sampler, posterior, chebyshev, dice, coin flip, coin toss, fair coin, lottery, benchmarking',
  'matrix-view':
    'matrix, matrix product, matrix multiplication, self attention, attention mechanism, attention weight, attention head, cross attention, softmax, logit, transformer block, transformer architecture, dp table, dynamic programming, edit distance, longest common subsequence, knapsack, confusion matrix, correlation matrix, covariance matrix, heatmap, heat map, convolution, adjacency matrix, tensor, payoff matrix, payoff, transition matrix, game theory, zero sum, normal form, spreadsheet, pixel, truth table, lookup table, contingency table, gram matrix, similarity matrix, distance matrix, floyd warshall, gaussian elimination, lu decomposition, sparse matrix, karnaugh',
  phasor:
    'fourier, frequency, spectrum, spectral analysis, spectral estimation, phasor, oscillation, oscillator, wave, ac circuit, alternating current, impedance, reactance, harmonic, fir, iir, filter design, low pass, high pass, band pass, digital filter, signal processing, signals and systems, sinusoid, sine, modulation, resonance, epicycle, complex exponential, euler formula, complex number, aliasing, nyquist, sampling theorem, fft, dft, laplace, bode, frequency response, transfer function, interference, standing wave, superposition, rlc, pll, antenna, acoustics, overtone, sound wave, radio, vibration, simple harmonic, z transform, phase shift, phase angle, power factor, three phase',
};

/** Plurals the rules below do not fold, of words some cue holds. */
const IRREGULAR: Record<string, string> = { matrices: 'matrix', automata: 'automaton', gases: 'gas', lenses: 'lens' };
/** Words whose final "s" is no plural: "logistics" is not "logistic" (a regression got a flow of supplies). */
const KEPT = new Set(['logistics', 'kinetics', 'optics']);
/** A word without its plural or its -ing, so "graphs" is "graph", "mutexes" is "mutex" and "sorting" is "sort". Crude, and the same on both sides. */
const fold = (word: string): string => {
  if (KEPT.has(word)) return word;
  let w = IRREGULAR[word] ?? word;
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(?:ss|x|tch|sh)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !/(?:ss|us|is)$/.test(w)) w = w.slice(0, -1);
  return w.length > 6 && w.endsWith('ing') ? w.slice(0, -3) : w;
};
/** A text as its folded words between spaces, so a cue is found as ` cue `. */
const folded = (text: string): string => ` ${(text.toLowerCase().replace(/['’]s\b/g, '').match(/[a-z0-9]+/g) ?? []).map(fold).join(' ')} `;
const CUES = (Object.entries(SUITS) as [VisualKind, string][]).map(([kind, cues]) => ({ kind, cues: cues.split(',').map((cue) => ({ text: folded(cue), words: folded(cue).trim().split(' ').length })) }));

/** What `suitedKinds` reads of a topic; a bare string is its title. */
export type TopicWords = string | { title: string; cluster?: string | null; summary?: string | null };

/**
 * The kinds a topic calls for, best first. Each cue found counts its words (a phrase says more than a word), twice
 * in the title or the cluster's name; one stray word in the summary calls for nothing. On a tie a cue in the title
 * wins over one only in the cluster's name ("Functions and scope" in a cluster about graphs is about functions).
 * Ranked kinds (what worked for this learner) come first; kinds nothing calls for fill the rest in their order above.
 * A cue is a phrase where its word alone has another field's meaning: "function" (Python's), "heap" (memory),
 * "random" (access), "spring" (the framework), "regression" (testing), "interpolation" (strings).
 */
export function suitedKinds(topic: TopicWords, ranked: VisualKind[] = [], n = 3): VisualKind[] {
  const of = typeof topic === 'string' ? { title: topic } : topic;
  const title = folded(of.title);
  const cluster = folded(of.cluster ?? '');
  const said = folded(of.summary ?? '');
  const scored = CUES.map(({ kind, cues }, order) => {
    let score = 0;
    let inTitle = 0;
    for (const cue of cues) {
      if (title.includes(cue.text)) {
        score += cue.words * 2;
        inTitle += cue.words;
      } else if (cluster.includes(cue.text)) score += cue.words * 2;
      else if (said.includes(cue.text)) score += cue.words;
    }
    return { kind, order, score: score < 2 ? 0 : score, inTitle };
  })
    .sort((a, b) => b.score - a.score || b.inTitle - a.inTitle || a.order - b.order)
    .map((x) => x.kind);
  return [...new Set([...ranked.filter((k) => k !== 'composite' && k !== 'explorer'), ...scored])].slice(0, n);
}

/** The shape lines for some kinds, for a thread's context or a turn note. */
export function visualShapes(kinds: VisualKind[]): string {
  return `Visual shapes for this topic:\n${kinds.map((k) => `- ${k}: ${VISUAL_SHAPES[k]}`).join('\n')}`;
}

/**
 * 8C: words in a learner's message that ask for one of the newest kinds. The
 * thread's context carries only a few kinds' shapes; when the learner asks for
 * another, its shape travels with that message (the live check found the
 * tutor guessing a shape it had not been shown).
 */
const ASKED: [VisualKind, RegExp][] = [
  ['computation-graph', /\b(backprop\w*|chain rule|computation(al)? graph|circuit|autodiff|gradients? (flow|coming|going) back)/i],
  ['transform', /\b(what (this|the|a) matrix does|(acting|acts) on the (plane|grid)|determinant|eigen\w* (direction|vector)s?|rotation matrix|shear)/i],
  ['distribution-lab', /\b(central limit|draw samples|histogram|p-value|tail (area|probability)|base rate|\d+ people|sampling distribution)/i],
  ['matrix-view', /\b(attention weights|softmax|matrix product|cell by cell|dp table|dynamic programming table|confusion matrix|heat ?map)/i],
  ['phasor', /\b(fourier|phasor|epicycle|circles? (that )?add up|rotating arrows?|square wave)/i],
];

export function askedKinds(text: string): VisualKind[] {
  return ASKED.filter(([, re]) => re.test(text)).map(([k]) => k);
}
