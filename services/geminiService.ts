import { GoogleGenAI } from "@google/genai";
import { RevivalStrategy, OutdatedItem } from "../types";
import { YoutubeVideoDetails } from "./videoUtils";

// Defined as a clear JSON structure example to ensure the model outputs valid JSON without comments
const SCHEMA_EXAMPLE = `
{
  "originalVideoMetadata": {
    "title": "Video Title",
    "publishDate": "2023-01-01",
    "currentViews": 15000
  },
  "segments": [
    {
      "startTime": "00:00:00",
      "endTime": "00:02:30",
      "summary": "Intro to topic",
      "subjects": ["React", "Class Components"],
      "needsUpdate": true
    }
  ],
  "outdatedItems": [
    {
      "subject": "State Management",
      "oldTool": "Redux (Old Style)",
      "newTool": "Redux Toolkit",
      "reason": "Redux Toolkit reduces boilerplate...",
      "impactScore": 8,
      "affectedSegmentIndices": [0]
    }
  ],
  "revivalPlan": {
    "title": "New Optimized Title",
    "description": "New Description...",
    "scriptOutline": "Markdown content..."
  },
  "predictedViews": 50000,
  "predictedEngagement": 85
}
`;

export const analyzeVideoAndCreateRevivalPlan = async (
  youtubeUrl: string,
  frames: { mimeType: string; data: string }[] | null,
  videoMetadata: YoutubeVideoDetails | null,
  onThinking: (text: string) => void
): Promise<RevivalStrategy> => {
  // Trim to avoid whitespace issues
  const apiKey = process.env.API_KEY?.trim();
  if (!apiKey || apiKey === "undefined" || apiKey === "") {
      throw new Error("API Key is missing or invalid in environment.");
  }

  const ai = new GoogleGenAI({ apiKey });
  const modelId = "gemini-3-pro-preview";

  let prompt = `
    You are a Content Revival Expert for YouTube Developers.
    I am providing a YouTube link: "${youtubeUrl}".
    
    ${videoMetadata ? `
    I have already retrieved the official video stats from the YouTube API:
    - Title: "${videoMetadata.title}"
    - Published Date: ${videoMetadata.publishDate}
    - Current View Count: ${videoMetadata.viewCount}
    - Channel: "${videoMetadata.channelTitle}"
    - Original Description: "${videoMetadata.description.substring(0, 300)}..."
    ` : 'I was unable to fetch official stats via API, so please estimate or find them during your research.'}
    
    Your task is to:
    1. Research the video using Google Search to understand its public reception, comments sentiment, and context.
    2. Analyze the provided keyframes from the video to understand the visual content and segments.
    3. Breakdown the video into small segments based on the visual and research context.
    4. For each segment, add a summary and identify the subject discussed.
    5. For each subject found, fact check it against google search and compare against latest standards (e.g. is the code outdated?).
    6. Map outdated tools to specific timestamped segments.
    7. Create a comprehensive revival strategy including a new title, description, and script outline.

    CRITICAL INSTRUCTION:
    You must "Think Out Loud" before providing the final structured JSON. 
    1. First, write a detailed analysis inside a <thinking> tag. Explain your research steps and your reasoning for each outdated item.
    2. Then, provide the final structured data inside a \`\`\`json\`\`\` code block.
    
    The JSON must strictly follow this structure (valid JSON, no comments):
    ${SCHEMA_EXAMPLE}
  `;

  const contents = [];
  
  // Pass keyframes to Gemini 3 Pro
  if (frames && frames.length > 0) {
    frames.forEach(frame => {
        contents.push({
            inlineData: {
                mimeType: frame.mimeType,
                data: frame.data
            }
        });
    });
    prompt += "\nI have attached a sequence of keyframes extracted from the video file for analysis.";
  }

  contents.push({ text: prompt });

  try {
    const responseStream = await ai.models.generateContentStream({
      model: modelId,
      contents: contents,
      config: {
        tools: [{ googleSearch: {} }],
      }
    });

    let fullText = "";
    let thinkingText = "";

    for await (const chunk of responseStream) {
      const text = chunk.text;
      if (text) {
        fullText += text;
      }

      const thinkingMatch = fullText.match(/<thinking>([\s\S]*?)(?:<\/thinking>|$)/);
      if (thinkingMatch) {
        thinkingText = thinkingMatch[1];
        onThinking(thinkingText);
      } else if (fullText.includes("<thinking>")) {
         thinkingText = fullText.split("<thinking>")[1] || "";
         onThinking(thinkingText);
      }
    }

    // Improved Regex to catch JSON blocks with or without 'json' language specifier, and case insensitive
    const jsonMatch = fullText.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    
    if (!jsonMatch) {
      console.error("Full text received:", fullText);
      throw new Error("Failed to parse JSON response from model output. The model did not return a valid JSON block.");
    }

    const jsonStr = jsonMatch[1];
    let parsedData: any;
    
    try {
        parsedData = JSON.parse(jsonStr);
    } catch (e) {
        console.error("JSON Parse Error:", e);
        console.error("JSON String:", jsonStr);
        throw new Error("Failed to parse the JSON returned by the AI.");
    }

    // Unwrapping logic to handle common model nesting behaviors
    let strategy = parsedData;
    if (parsedData.RevivalStrategy) strategy = parsedData.RevivalStrategy;
    else if (parsedData.revivalStrategy) strategy = parsedData.revivalStrategy;
    
    // Validate critical fields to prevent "empty dashboard" syndrome
    if (!strategy.originalVideoMetadata) {
        if (videoMetadata) {
             // Fallback: use API metadata if model failed to echo it
             strategy.originalVideoMetadata = {
                title: videoMetadata.title,
                publishDate: videoMetadata.publishDate,
                currentViews: parseInt(videoMetadata.viewCount) || 0
            };
        } else {
            console.warn("Missing originalVideoMetadata, attempting to reconstruct...");
            strategy.originalVideoMetadata = {
                title: "Unknown Title",
                publishDate: "Unknown Date",
                currentViews: 0
            };
        }
    }

    return strategy as RevivalStrategy;

  } catch (error) {
    console.error("Analysis failed:", error);
    throw error;
  }
};

/**
 * Generates a video using Veo based on an image context (image-to-video).
 * We use image-to-video because passing raw video bytes for video-to-video editing 
 * often results in encoding/argument errors via the current API.
 */
export const generateVeoVideo = async (
  imageContext: { mimeType: string; data: string },
  prompt: string
): Promise<string> => {
    // Ensure we use the latest injected key, trimmed for safety
    const apiKey = process.env.API_KEY?.trim();
    if (!apiKey || apiKey === "undefined" || apiKey === "") {
        console.error("Invalid API Key state during Veo call");
        throw new Error("API Key is missing or invalid. Please re-select your key.");
    }
  
    const ai = new GoogleGenAI({ apiKey });
    const modelId = "veo-3.1-fast-generate-preview";

    try {
      console.log("Starting video generation with prompt:", prompt);
      
      let operation = await ai.models.generateVideos({
        model: modelId,
        prompt: prompt,
        image: {
            imageBytes: imageContext.data,
            mimeType: imageContext.mimeType
        },
        config: {
            numberOfVideos: 1,
            resolution: '720p',
            aspectRatio: '16:9'
        }
      });

      console.log("Video operation started:", operation);

      // Poll for completion
      while (!operation.done) {
        await new Promise(resolve => setTimeout(resolve, 5000)); // Poll every 5s
        operation = await ai.operations.getVideosOperation({operation: operation});
        console.log("Polling video status...", operation.metadata);
      }

      const videoUri = operation.response?.generatedVideos?.[0]?.video?.uri;
      if (!videoUri) {
          throw new Error("Video generation completed but no URI returned.");
      }

      // Return the URI with the API key appended so it can be fetched/played by the frontend
      // This ensures the same key used for generation is used for retrieval
      return `${videoUri}&key=${apiKey}`;

    } catch (error) {
      console.error("Video generation failed:", error);
      throw error;
    }
};