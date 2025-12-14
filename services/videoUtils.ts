export interface YoutubeVideoDetails {
  title: string;
  publishDate: string;
  viewCount: string;
  channelTitle: string;
  description: string;
}

/**
 * Extracts the YouTube Video ID from a given URL.
 */
export const getYoutubeVideoId = (url: string): string | null => {
  const regExp = /^.*(youtu.be\/|v\/|u\/\w\/|embed\/|watch\?v=|&v=)([^#&?]*).*/;
  const match = url.match(regExp);
  return (match && match[2].length === 11) ? match[2] : null;
};

/**
 * Fetches video details directly from YouTube Data API.
 */
export const fetchYoutubeVideoDetails = async (videoId: string): Promise<YoutubeVideoDetails | null> => {
  const apiKey = process.env.API_KEY?.trim();
  if (!apiKey) return null;

  // YouTube Data API v3 endpoint
  const url = `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${videoId}&key=${apiKey}`;

  try {
    const response = await fetch(url);
    if (!response.ok) {
        console.warn("YouTube API Error:", response.status, response.statusText);
        return null;
    }
    const data = await response.json();
    if (data.items && data.items.length > 0) {
      const item = data.items[0];
      return {
        title: item.snippet.title,
        publishDate: item.snippet.publishedAt.split('T')[0],
        viewCount: item.statistics.viewCount,
        channelTitle: item.snippet.channelTitle,
        description: item.snippet.description
      };
    }
    return null;
  } catch (error) {
    console.warn("Failed to fetch YouTube details:", error);
    return null;
  }
};

/**
 * Fetches the high-res thumbnail for a YouTube video and converts it to a base64 string.
 * Uses a CORS proxy to allow client-side fetching.
 */
export const getYoutubeThumbnail = async (videoId: string): Promise<{ mimeType: string; data: string } | null> => {
  try {
    const thumbnailUrl = `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
    // Use a public CORS proxy for demo purposes
    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(thumbnailUrl)}`;
    
    const response = await fetch(proxyUrl);
    if (!response.ok) return null;
    
    const blob = await response.blob();
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const base64data = reader.result as string;
        resolve({
          mimeType: 'image/jpeg',
          data: base64data.split(',')[1]
        });
      };
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch (error) {
    console.warn("Failed to fetch thumbnail:", error);
    return null;
  }
};

/**
 * Converts a File object (uploaded by user) to a base64 string suitable for the Gemini API.
 */
export const fileToGenerativePart = async (file: File): Promise<{ mimeType: string; data: string }> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const base64String = reader.result as string;
      // Remove data url prefix (e.g. "data:video/mp4;base64,")
      const data = base64String.split(',')[1];
      resolve({
        mimeType: file.type,
        data: data
      });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
};

/**
 * Extracts the first frame from a video file to use as an image input (High Quality).
 */
export const extractFirstFrameFromVideoFile = async (file: File): Promise<{ mimeType: string; data: string }> => {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    
    const url = URL.createObjectURL(file);
    video.src = url;

    // Wait for data to load enough to seek
    video.onloadeddata = () => {
      video.currentTime = 0.0; 
    };

    video.onseeked = () => {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth || 1280;
      canvas.height = video.videoHeight || 720;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg');
        URL.revokeObjectURL(url);
        resolve({
          mimeType: 'image/jpeg',
          data: dataUrl.split(',')[1]
        });
      } else {
        URL.revokeObjectURL(url);
        resolve({ mimeType: 'image/jpeg', data: '' });
      }
    };
    
    video.onerror = () => {
         URL.revokeObjectURL(url);
         console.error("Error loading video for frame extraction");
         resolve({ mimeType: 'image/jpeg', data: '' });
    }
  });
};

/**
 * Extracts a sequence of keyframes from a video file for content analysis.
 * Reduces payload size compared to sending full video.
 */
export const extractKeyFramesFromVideo = async (file: File, numFrames: number = 10): Promise<{ mimeType: string; data: string }[]> => {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    const objectUrl = URL.createObjectURL(file);
    video.src = objectUrl;

    const frames: { mimeType: string; data: string }[] = [];
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');

    // Timeout safety in case video fails to load/seek
    const safetyTimeout = setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
        console.warn("Video frame extraction timed out, returning collected frames.");
        resolve(frames);
    }, 15000);

    video.onloadedmetadata = async () => {
      const duration = (isFinite(video.duration) && video.duration > 0) ? video.duration : 10;
      const interval = duration / Math.max(1, numFrames); 
      let currentIdx = 0;

      const processFrame = () => {
          if (currentIdx >= numFrames) {
              clearTimeout(safetyTimeout);
              URL.revokeObjectURL(objectUrl);
              resolve(frames);
              return;
          }

          const time = currentIdx * interval;
          video.currentTime = time;
      };

      video.onseeked = () => {
          if (ctx) {
              // Resize to reasonable analysis size (e.g., 640px width) to save tokens
              const scale = Math.min(1, 640 / (video.videoWidth || 640));
              canvas.width = (video.videoWidth || 1280) * scale;
              canvas.height = (video.videoHeight || 720) * scale;
              
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              frames.push({
                  mimeType: 'image/jpeg',
                  data: canvas.toDataURL('image/jpeg', 0.6).split(',')[1] // 60% quality jpeg
              });
          }
          currentIdx++;
          processFrame();
      };
      
      // Start the loop
      processFrame();
    };
    
    video.onerror = () => {
        clearTimeout(safetyTimeout);
        URL.revokeObjectURL(objectUrl);
        resolve([]);
    };
  });
};

/**
 * Generates a placeholder frame if thumbnail fetching fails.
 */
export const generatePlaceholderFrame = (): { mimeType: string; data: string } => {
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#18181b'; // zinc-900
    ctx.fillRect(0, 0, 1280, 720);
    ctx.fillStyle = '#4f46e5'; // indigo-600
    ctx.font = 'bold 48px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Video Content', 640, 360);
    
    const dataUrl = canvas.toDataURL('image/jpeg');
    return {
      mimeType: 'image/jpeg',
      data: dataUrl.split(',')[1]
    };
  }
  return { mimeType: 'image/jpeg', data: '' };
};