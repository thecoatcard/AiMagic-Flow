import mermaid from 'mermaid';

let counter = 0;

const DARK = {
  primaryColor: '#0b2a4a',
  primaryBorderColor: '#1e4f8a',
  primaryTextColor: '#cfe3ff',
  lineColor: '#9aa4b2',
  textColor: '#e6edf3',
  secondaryColor: '#12263f',
  tertiaryColor: '#0f1b2d',
  edgeLabelBackground: '#0f1b2d',
};

// Strict mode: Mermaid cleans the diagram text and the SVG, and links or scripts in it are not run.
window.AiMagicMermaid = {
  async render(code, dark) {
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      theme: dark ? 'base' : 'default',
      themeVariables: dark ? DARK : {},
    });
    counter += 1;
    const { svg } = await mermaid.render(`aiMagicMermaid${counter}`, code);
    return svg;
  },
};
