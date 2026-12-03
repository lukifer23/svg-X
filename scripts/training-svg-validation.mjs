import { optimize } from "svgo";

export const validateSvg = (svg, source) => {
  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(svg))
    throw new Error(`XML declarations are forbidden in ${source}`);
  if (/<\?xml-stylesheet\b/i.test(svg))
    throw new Error(`External stylesheets are forbidden in ${source}`);
  let root = false;
  optimize(svg, {
    path: source,
    plugins: [
      {
        name: "self-contained-svg",
        fn: () => ({
          element: {
            enter(node) {
              if (node.name === "svg") root = true;
              if (
                [
                  "script",
                  "foreignobject",
                  "image",
                  "feimage",
                  "style",
                ].includes(node.name.toLowerCase())
              )
                throw new Error(
                  `Unsupported SVG element in ${source}: ${node.name}`,
                );
              for (const [name, value] of Object.entries(node.attributes)) {
                const attribute = name.toLowerCase();
                if (
                  attribute.startsWith("on") ||
                  ((attribute === "href" || attribute.endsWith(":href")) &&
                    !/^#[\w.-]+$/.test(value)) ||
                  attribute === "style" ||
                  (/url\s*\(/i.test(value) &&
                    !/^url\(\s*#[\w.-]+\s*\)$/.test(value))
                )
                  throw new Error(
                    `Unsupported SVG reference or style in ${source}: ${name}`,
                  );
              }
            },
          },
        }),
      },
    ],
  });
  if (!root) throw new Error(`Missing SVG root in ${source}`);
};
