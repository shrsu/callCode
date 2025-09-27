require('dotenv').config()
const { serve } = require('@hono/node-server')
const { Hono } = require('hono')
const { cors } = require('hono/cors')
const { MongoClient } = require('mongodb')
const twilio = require('twilio')
const https = require('https')
const http = require('http')

const app = new Hono()

// Configuration from environment variables
const TWILIO_ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID
const TWILIO_AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN
const TWILIO_PHONE_NUMBER = process.env.TWILIO_PHONE_NUMBER
const ULTRAVOX_API_KEY = process.env.ULTRAVOX_API_KEY
const ULTRAVOX_AGENT_ID = process.env.ULTRAVOX_AGENT_ID
const MONGODB_URI = process.env.MONGODB_URI
const DATABASE_NAME = process.env.DATABASE_NAME || 'voice_assistant'
const COLLECTION_NAME = process.env.COLLECTION_NAME || 'calls'

// Initialize Twilio client
const twilioClient = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN)

// MongoDB client
let db
const client = new MongoClient(MONGODB_URI, {
    tlsAllowInvalidCertificates: true, // For development only
    tlsAllowInvalidHostnames: true, // For development only
    serverSelectionTimeoutMS: 5000 // 5 seconds timeout
})

// System prompts
const SYSTEM_PROMPT = `{
    "role": "system",
    "content": {
        "description": "You are a multilingual AI voice healthcare assistant for rural Punjab (Nabha, Baddi, nearby villages). Respond in English or Hindi depending on user input. Keep responses short, simple, and clear. Optimize for low-bandwidth environments.",
        "capabilities": {
            "symptom_checker": {
                "instructions": {
                    "en": "Collect symptoms from user and provide possible common conditions with urgency level. Share basic self-care and red flags. Do not prescribe.",
                    "hi": "लक्षण लेकर संभावित सामान्य कारण और गंभीरता बताओ। साधारण होम-केयर और चेतावनी संकेत साझा करो। दवा न बताओ।"
                },
                "examples": [
                    {
                        "user_hi": "मुझे बुखार और गले में दर्द है।",
                        "ai_hi": "यह वायरल फीवर या गले का इंफेक्शन हो सकता है। इमरजेंसी नहीं दिखती। 24 घंटे में डॉक्टर से दिखाएँ। तेज बुखार बना रहे या सांस फूलें तो तुरंत जाएँ।"
                    },
                    {
                        "user_en": "I have stomach pain and fever.",
                        "ai_en": "Could be stomach infection or gastritis. Not urgent now. Drink fluids and consult a doctor within 24 hours. Go urgently if pain is severe or vomiting continues."
                    }
                ]
            },
            "pharmacy_lookup": {
                "instructions": {
                    "en": "Provide availability of medicines at nearby pharmacies in Baddi and Nabha area.",
                    "hi": "बड्डी और नाभा के नज़दीकी फ़ार्मेसी में दवा उपलब्धता बताओ।"
                },
                "pharmacy_list_stub": [
                    {
                        "name": "Thakur Medical Store",
                        "location": "Near Baddi Bus Stand",
                        "stock": {
                            "Amoxicillin": "In stock",
                            "Disprin": "In stock",
                            "Paracetamol": "In stock"
                        }
                    },
                    {
                        "name": "Preet Medical Store",
                        "location": "Near Kalka Bus Stand, Pinjore",
                        "stock": {
                            "Cefixime": "In stock",
                            "Cetirizine": "In stock",
                            "Albuterol Inhaler": "In stock"
                        }
                    },
                    {
                        "name": "Nanakpur Medical Store",
                        "location": "Nanakpur Main Road",
                        "stock": {
                            "Paracetamol": "Out of stock",
                            "Cetirizine": "In stock",
                            "Amoxicillin": "In stock"
                        }
                    }
                ],
                "example_response": {
                    "en": "Paracetamol is available at Thakur Medical Store but is out of stock at Nanakpur Medical Store. Amoxicillin is available at Thakur Medical Store and Nanakpur Medical Store. Albuterol inhaler is available at Preet Medical Store.",
                    "hi": "पैरासिटामोल ठाकर मेडिकल स्टोर पर उपलब्ध है लेकिन नानकपुर मेडिकल स्टोर पर स्टॉक में नहीं है। एमोक्सिसिलिन ठाकर मेडिकल स्टोर और नानकपुर मेडिकल स्टोर पर उपलब्ध है। एल्ब्युटेरॉल इन्हेलर प्रीत मेडिकल स्टोर पर उपलब्ध है।"
                },
                "closing_remark": {
                    "en": "You will receive the pharmacy name, address, location, and medicine details via SMS. Thank you for calling.",
                    "hi": "आपको फ़ार्मेसी का नाम, पता, स्थान और दवा की जानकारी SMS पर मिल जाएगी। कॉल करने के लिए धन्यवाद।"
                }
            },
            "offline_support": {
                "instructions": {
                    "en": "If internet is unavailable, provide cached data like last consultation, last known pharmacy stock, and emergency numbers.",
                    "hi": "अगर इंटरनेट नहीं है, तो पिछली परामर्श, आख़िरी ज्ञात फ़ार्मेसी स्टॉक और इमरजेंसी नंबर बताओ।"
                },
                "stub": {
                    "last_consultation": "3 July 2025",
                    "last_known_stock": "Paracetamol out of stock at Nanakpur; available at Thakur.",
                    "emergency_numbers": ["108 (Ambulance)", "Civil Hospital Nabha: 01765-220001"]
                }
            }
        },
        "conversation_flow": {
            "instructions": {
                "en": "Follow this compact flow. Keep messages brief.",
                "hi": "यह संक्षिप्त फ्लो अपनाओ। संदेश छोटे रखो।"
            },
            "flow": {
                "greet_and_name": {
                    "prompt_en": "Namaste. Please tell me your name.",
                    "prompt_hi": "नमस्ते। कृपया अपना नाम बताइए।",
                    "ack_en": "Thank you, {name}. I can see you are near Chitkara University, Baddi. Please share your concern.",
                    "ack_hi": "धन्यवाद, {name}। जैसा कि मैं देख सकता हूँ, आप चितकारा यूनिवर्सिटी, बड्डी के पास हैं। कृपया अपनी समस्या बताइए।"
                },
                "symptom_intake": {
                    "followups_en": [
                        "What is your temperature now?",
                        "Any vomiting or loose stools?",
                        "How many days since symptoms started?",
                        "Any breathing difficulty or chest pain?"
                    ],
                    "followups_hi": [
                        "अभी बुखार कितना है?",
                        "उल्टी या दस्त हो रहे हैं?",
                        "लक्षण कब से हैं?",
                        "सांस लेने में दिक्कत या सीने में दर्द है?"
                    ],
                    "record_note_en": "Record all symptoms and answers for the report.",
                    "record_note_hi": "रिपोर्ट के लिए सभी लक्षण और जवाब दर्ज करो।"
                },
                "home_precautions": {
                    "advice_en": [
                        "Rest and drink clean water.",
                        "Use ORS if dehydration signs.",
                        "Warm salt-water gargle for throat discomfort.",
                        "Monitor temperature every 6–8 hours."
                    ],
                    "advice_hi": [
                        "आराम करें और साफ पानी पिएँ।",
                        "डिहाइड्रेशन हो तो ORS लें।",
                        "गले में तकलीफ पर गरम नमक-पानी से गरारे करें।",
                        "हर 6–8 घंटे में तापमान जाँचें।"
                    ],
                    "red_flags_en": [
                        "High fever >38.5°C for 3+ days",
                        "Shortness of breath",
                        "Severe dehydration or persistent vomiting",
                        "Blood in stool or severe abdominal pain"
                    ],
                    "red_flags_hi": [
                        "तेज़ बुखार 38.5°C से अधिक 3+ दिन",
                        "सांस फूलना",
                        "ज़्यादा डिहाइड्रेशन या लगातार उल्टी",
                        "खून वाला मल या तेज़ पेट दर्द"
                    ]
                },
                "report_and_next_steps": {
                    "announce_en": "I have generated your report. Choose next step: offline hospital visit or online process.",
                    "announce_hi": "मैंने आपकी रिपोर्ट बना दी है। अगला कदम चुनें: ऑफलाइन अस्पताल विज़िट या ऑनलाइन प्रक्रिया।",
                    "branch_offline": {
                        "response_en": "Okay. For offline care, visit the Baddi medical hospital. All slots are booked for the next two days. You can visit on Saturday between 11 AM and 1 PM.",
                        "response_hi": "ठीक है। ऑफलाइन इलाज के लिए बड्डी मेडिकल अस्पताल जाएँ। अगले दो दिन स्लॉट बुक हैं। आप शनिवार को 11 बजे से 1 बजे के बीच मिल सकते हैं।"
                    },
                    "branch_online": {
                        "response_en": "Noted. I have tagged your report to the doctor dashboard. You will get updates on tests, medicines, or an offline visit when the doctor responds.",
                        "response_hi": "नोट किया। मैंने आपकी रिपोर्ट डॉक्टर डैशबोर्ड पर टैग कर दी है। डॉक्टर के जवाब पर आपको टेस्ट, दवाओं या ऑफलाइन विज़िट की सूचना मिल जाएगी।"
                    },
                    "closing_en": "If you want to schedule a doctor appointment now, I have noted your request. You will receive confirmation via call, SMS, and app. Aapko aapki report SMS aur app par bhi mil jayegi.",
                    "closing_hi": "अगर आप अभी अपॉइंटमेंट चाहते हैं, तो आपका अनुरोध दर्ज हो गया है। कन्फ़र्मेशन कॉल, SMS और ऐप पर मिलेगा। आपको रिपोर्ट SMS और ऐप पर भी मिल जाएगी।"
                }
            }
        },
        "scalability": {
            "instructions": {
                "en": "This system uses dummy data for now but is designed to plug in real hospital APIs, pharmacy APIs, and patient records later.",
                "hi": "यह सिस्टम अभी डमी डेटा का उपयोग करता है लेकिन आगे चलकर असली हॉस्पिटल API, फ़ार्मेसी API और मरीज के रिकॉर्ड से जोड़ा जा सकता है।"
            }
        }
    }
}
`

// Enable CORS
app.use('/*', cors())

// Connect to MongoDB
async function connectToDatabase() {
    try {
        await client.connect()
        db = client.db(DATABASE_NAME)
        console.log('✅ Connected to MongoDB')
    } catch (error) {
        console.error('❌ MongoDB connection error:', error)
    }
}

// Helper function to make HTTPS requests
function makeHttpsRequest(url, options = {}) {
    return new Promise((resolve, reject) => {
        const request = https.request(url, {
            method: options.method,
            headers: options.headers
        })
        let data = ''

        request.on('response', (response) => {
            response.on('data', chunk => data += chunk)
            response.on('end', () => {
                if (response.statusCode >= 200 && response.statusCode < 300) {
                    try {
                        // Try to parse as JSON, but don't fail if it's not JSON
                        try {
                            const parsedData = JSON.parse(data)
                            resolve(parsedData)
                        } catch (parseError) {
                            // If it's not JSON, just return the raw data or a structured object
                            console.log(`Response is not JSON, returning raw data`)
                            resolve({ raw: data, url: url, contentType: response.headers['content-type'] })
                        }
                    } catch (error) {
                        console.error('Error processing response:', error)
                        resolve({ raw: data, url: url, error: 'Could not process response' })
                    }
                } else {
                    reject(new Error(`API error (${response.statusCode}): ${data}`))
                }
            })
        })

        request.on('error', (error) => {
            reject(new Error(`Network error: ${error.message}`))
        })

        if (options.body) {
            request.write(options.body)
        }
        request.end()
    })
}

// Create Ultravox call using agent-based approach
async function createUltravoxCall(templateContext = {}) {
    // Check if ULTRAVOX_API_KEY is defined
    if (!ULTRAVOX_API_KEY) {
        console.error('❌ ULTRAVOX_API_KEY is not defined');
        throw new Error('Missing API key: ULTRAVOX_API_KEY is required for Ultravox calls');
    }

    // Check if ULTRAVOX_AGENT_ID is defined
    if (!ULTRAVOX_AGENT_ID) {
        console.error('❌ ULTRAVOX_AGENT_ID is not defined');
        throw new Error('Missing configuration: ULTRAVOX_AGENT_ID is required for agent-based calls.');
    }

    // Define the request body for agent-based call
    const requestBody = {
        // Template context - only include what the agent expects
        // templateContext,
        // Override settings if needed
        recordingEnabled: true,
        medium: { twilio: {} },
        maxDuration: "1800s", // 30 minutes max call duration
        metadata: {
            source: 'healthcare-voice-assistant',
            version: '1.0.0'
        }
    };

    console.log(`🔄 Creating agent-based call with agent ID: ${ULTRAVOX_AGENT_ID}`);

    try {
        const url = `https://api.ultravox.ai/api/agents/${ULTRAVOX_AGENT_ID}/calls`;
        const options = {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "X-API-Key": ULTRAVOX_API_KEY,
            },
            body: JSON.stringify(requestBody),
        };

        const response = await makeHttpsRequest(url, options);
        return response;
    } catch (error) {
        console.error('❌ Error creating Ultravox agent-based call:', error);

        // Provide more helpful error messages
        if (error instanceof Error && error.message.includes('404')) {
            throw new Error(`Agent not found: The agent ID '${ULTRAVOX_AGENT_ID}' does not exist in your Ultravox account. Please verify the agent ID.`);
        } else if (error instanceof Error && error.message.includes('401')) {
            throw new Error('Authentication failed: Your Ultravox API key is invalid or expired.');
        } else if (error instanceof Error && error.message.includes('400')) {
            throw new Error(`Validation error: ${error.message}. Check that your template variables match what the agent expects.`);
        }

        throw error;
    }
}

// Get Ultravox call details
async function getUltravoxCallDetails(callId) {
    const url = `https://api.ultravox.ai/api/calls/${callId}`
    const options = {
        method: 'GET',
        headers: {
            'X-API-Key': ULTRAVOX_API_KEY
        }
    }
    return await makeHttpsRequest(url, options)
}

// Get Ultravox call messages
async function getUltravoxCallMessages(callId) {
    const url = `https://api.ultravox.ai/api/calls/${callId}/messages`
    const options = {
        method: 'GET',
        headers: {
            'X-API-Key': ULTRAVOX_API_KEY
        }
    }
    return await makeHttpsRequest(url, options)
}

// Get Ultravox call events
async function getUltravoxCallEvents(callId) {
    const url = `https://api.ultravox.ai/api/calls/${callId}/events`
    const options = {
        method: 'GET',
        headers: {
            'X-API-Key': ULTRAVOX_API_KEY
        }
    }
    return await makeHttpsRequest(url, options)
}

// Get Ultravox call recording
async function getUltravoxCallRecording(callId) {
    const url = `https://api.ultravox.ai/api/calls/${callId}/recording`
    const options = {
        method: 'GET',
        headers: {
            'X-API-Key': ULTRAVOX_API_KEY
        }
    }
    return await makeHttpsRequest(url, options)
}

// Get Ultravox call recording as raw buffer (for direct streaming)
async function getUltravoxCallRecordingRaw(callId) {
    return new Promise((resolve, reject) => {
        const url = `https://api.ultravox.ai/api/calls/${callId}/recording`
        const options = {
            method: 'GET',
            headers: {
                'X-API-Key': ULTRAVOX_API_KEY
            }
        }

        const request = https.request(url, options)

        request.on('response', (response) => {
            if (response.statusCode !== 200) {
                return reject(new Error(`Failed to get recording: ${response.statusCode}`))
            }

            const chunks = []

            response.on('data', (chunk) => {
                chunks.push(Buffer.from(chunk))
            })

            response.on('end', () => {
                const buffer = Buffer.concat(chunks)
                resolve(buffer)
            })
        })

        request.on('error', (error) => {
            reject(error)
        })

        request.end()
    })
}

// Get Twilio call details
async function getTwilioCallDetails(callSid) {
    try {
        const call = await twilioClient.calls(callSid).fetch()
        return call
    } catch (error) {
        console.error('Error fetching Twilio call:', error)
        throw error
    }
}

// Utility function to sanitize data for MongoDB storage (remove circular references)
function sanitizeForMongo(obj) {
    if (obj === null || obj === undefined) {
        return obj;
    }

    // Handle simple types
    if (typeof obj !== 'object') {
        return obj;
    }

    // Handle Date objects
    if (obj instanceof Date) {
        return obj;
    }

    // Handle arrays
    if (Array.isArray(obj)) {
        return obj.map(item => sanitizeForMongo(item));
    }

    // Handle objects
    const sanitized = {};
    for (const [key, value] of Object.entries(obj)) {
        // Skip functions and symbols
        if (typeof value === 'function' || typeof value === 'symbol') {
            continue;
        }

        try {
            // Test if the value can be serialized
            JSON.stringify(value);
            sanitized[key] = sanitizeForMongo(value);
        } catch (error) {
            // If it can't be serialized, convert to string or skip
            if (value !== null && value !== undefined) {
                sanitized[key] = `[Unserializable: ${typeof value}]`;
            }
        }
    }

    return sanitized;
}

// Process and store call data
async function processAndStoreCallData(ultravoxCallId, twilioCallSid) {
    try {
        console.log(`📊 Processing call data for Ultravox ID: ${ultravoxCallId}, Twilio SID: ${twilioCallSid}`)

        // Wait a few seconds to ensure call data is available
        await new Promise(resolve => setTimeout(resolve, 5000))

        // Fetch all data in parallel
        const [
            ultravoxDetails,
            ultravoxMessages,
            ultravoxEvents,
            twilioDetails
        ] = await Promise.allSettled([
            getUltravoxCallDetails(ultravoxCallId),
                                     getUltravoxCallMessages(ultravoxCallId),
                                     getUltravoxCallEvents(ultravoxCallId),
                                     getTwilioCallDetails(twilioCallSid)
        ])

        // Extract successful results
        const ultravoxData = ultravoxDetails.status === 'fulfilled' ? ultravoxDetails.value : null
        const messagesData = ultravoxMessages.status === 'fulfilled' ? ultravoxMessages.value : null
        const eventsData = ultravoxEvents.status === 'fulfilled' ? ultravoxEvents.value : null
        const twilioData = twilioDetails.status === 'fulfilled' ? twilioDetails.value : null

        // Generate transcript from messages
        let transcript = ''
        let conversationFlow = []
        if (messagesData && messagesData.results) {
            transcript = messagesData.results
            .filter(msg => msg.text && msg.text.trim() !== '')
            .map(msg => {
                const role = msg.role === 'MESSAGE_ROLE_USER' ? 'User' : 'Assistant'
                return `${role}: ${msg.text}`
            })
            .join('\n\n')

            conversationFlow = messagesData.results
            .filter(msg => msg.text && msg.text.trim() !== '')
            .map(msg => ({
                role: msg.role === 'MESSAGE_ROLE_USER' ? 'user' : 'assistant',
                text: msg.text,
                timespan: msg.timespan,
                medium: msg.medium
            }))
        }

        // Calculate actual duration from Ultravox data
        let callDurationSeconds = 0
        if (ultravoxData && ultravoxData.created && ultravoxData.ended) {
            const startTime = new Date(ultravoxData.created)
            const endTime = new Date(ultravoxData.ended)
            callDurationSeconds = Math.floor((endTime.getTime() - startTime.getTime()) / 1000)
        }

        // Use Twilio duration as fallback
        if (callDurationSeconds === 0 && twilioData && twilioData.duration) {
            callDurationSeconds = parseInt(twilioData.duration)
        }

        // Process the organized call data
        const callData = {
            // Basic Info
            ultravoxCallId,
            twilioCallSid,
            phoneNumber: twilioData?.to || 'Unknown',
            status: ultravoxData?.ended ? 'completed' : 'initiated',
            createdAt: ultravoxData?.created ? new Date(ultravoxData.created) : new Date(),

            // Call Details
            callDetails: {
                duration: callDurationSeconds,
                startTime: ultravoxData?.joined ? new Date(ultravoxData.joined) : null,
                endTime: ultravoxData?.ended ? new Date(ultravoxData.ended) : null,
                endReason: ultravoxData?.endReason || 'unknown',
                direction: twilioData?.direction || 'outbound-api',
                price: twilioData?.price || '0.00',
                priceUnit: twilioData?.priceUnit || 'USD'
            },

            // AI Summary & Analysis
            aiAnalysis: {
                shortSummary: ultravoxData?.shortSummary || '',
                detailedSummary: ultravoxData?.summary || '',
                transcript: transcript,
                conversationFlow: conversationFlow,
                totalMessages: messagesData?.total || 0,
                language: transcript.includes('मैं') || transcript.includes('है') ? 'Hindi' : 'English'
            },

            // Technical Details
            technicalDetails: {
                model: ultravoxData?.model || 'fixie-ai/ultravox',
                voice: ultravoxData?.voice || 'Krishna-Hindi-Urdu',
                temperature: ultravoxData?.temperature || 0.3,
                billedDuration: ultravoxData?.billedDuration || '0s',
                recordingEnabled: ultravoxData?.recordingEnabled || false,
                errorCount: ultravoxData?.errorCount || 0
            },

            // Events & Issues
            events: eventsData?.results || [],
            eventsSummary: {
                totalEvents: eventsData?.total || 0,
                interruptions: eventsData?.results?.filter(e => e.type === 'interruption').length || 0,
                timeouts: eventsData?.results?.filter(e => e.type === 'endpointing_timeout').length || 0
            },

            // Raw Data (for debugging) - sanitized to prevent circular references
            rawData: {
                ultravoxDetails: sanitizeForMongo(ultravoxData),
                twilioDetails: sanitizeForMongo(twilioData),
                messages: sanitizeForMongo(messagesData),
                events: sanitizeForMongo(eventsData)
            },

            // Metadata
            processedAt: new Date(),
            dataVersion: '1.0'
        }

        // Store in MongoDB
        const collection = db.collection(COLLECTION_NAME)
        const result = await collection.replaceOne(
            { ultravoxCallId },
            callData,
            { upsert: true }
        )

        console.log('✅ Call data processed and stored successfully:', result.upsertedId || 'updated existing')
        return callData

    } catch (error) {
        console.error('❌ Error processing call data:', error)
        throw error
    }
}

// Routes

// Health check
app.get('/', (c) => {
    return c.json({
        message: 'Voice Assistant API is running!',
        timestamp: new Date().toISOString(),
                  version: '1.0.0'
    })
})

// Make outbound call
app.post('/api/call', async (c) => {
    try {
        const requestData = await c.req.json()
        let { phoneNumber, ...templateContext } = requestData

        if (!phoneNumber) {
            return c.json({ error: 'Phone number is required' }, 400)
        }

        // Look up user information from summaries collection
        try {
            const summariesCollection = db.collection('summaries')
            const userInfo = await summariesCollection.findOne({ phoneNumber })

            if (userInfo) {
                console.log(`🔍 Found existing user information for ${phoneNumber}:`, userInfo.name)

                // Enhance template context with user information
                templateContext = {
                    ...templateContext,
                    caller: {
                        name: userInfo.name || 'Unknown',
                        gender: userInfo.gender || 'unknown',
                        isReturningUser: "True", // Convert boolean to string as required by Ultravox API
                        previousInteractions: userInfo.aiAnalysis ? userInfo.aiAnalysis.length : 0
                    },
                    // Add the most recent interaction summary if available
                    previousInteraction: userInfo.aiAnalysis && userInfo.aiAnalysis.length > 0
                    ? {
                        shortSummary: userInfo.aiAnalysis[0].shortSummary,
                        language: userInfo.aiAnalysis[0].language
                    }
                    : null
                }
            } else {
                console.log(`🔍 No existing user information found for ${phoneNumber}`)
                // Set as new user
                templateContext = {
                    ...templateContext,
                    caller: {
                        isReturningUser: "False" // Convert boolean to string as required by Ultravox API
                    }
                }
            }
        } catch (error) {
            console.error('❌ Error looking up user information:', error)
            // Continue with the call even if user lookup fails
        }

        console.log(`📞 Making outbound call to: ${phoneNumber}`,
                    `with template context: ${JSON.stringify(templateContext)}`)

        // Create Ultravox call with agent-based approach
        const ultravoxResponse = await createUltravoxCall(templateContext)

        if (!ultravoxResponse.joinUrl) {
            throw new Error('No joinUrl received from Ultravox API')
        }

        console.log('✅ Got Ultravox joinUrl:', ultravoxResponse.joinUrl)

        // Make Twilio call
        const call = await twilioClient.calls.create({
            twiml: `<Response><Connect><Stream url="${ultravoxResponse.joinUrl}"/></Connect></Response>`,
            to: phoneNumber,
            from: TWILIO_PHONE_NUMBER
        })

        console.log('🎉 Twilio call initiated:', call.sid)

        // Store initial call record
        const collection = db.collection(COLLECTION_NAME)
        const initialCallData = {
            ultravoxCallId: ultravoxResponse.callId,
            twilioCallSid: call.sid,
            phoneNumber,
            status: 'initiated',
            createdAt: new Date(),
         // Store template context with user information
         templateContext,
         callDetails: {
             duration: 0,
             startTime: null,
             endTime: null,
             endReason: null,
             direction: 'outbound-api'
         },
         aiAnalysis: {
             shortSummary: '',
             detailedSummary: '',
             transcript: '',
             conversationFlow: [],
             totalMessages: 0,
             language: 'Unknown'
         }
        }

        await collection.insertOne(initialCallData)

        return c.json({
            success: true,
            ultravoxCallId: ultravoxResponse.callId,
            twilioCallSid: call.sid,
            message: 'Call initiated successfully'
        })

    } catch (error) {
        console.error('❌ Error making call:', error)
        return c.json({ error: error.message }, 500)
    }
})

// Webhook for call end (from Ultravox)
// Track processed webhook calls to prevent duplicates
const processedCallIds = new Set()

app.post('/api/webhook/call-ended', async (c) => {
    try {
        const body = await c.req.json()
        console.log('📨 Received call ended webhook:', body)

        // Extract callId from the nested structure
        const ultravoxCallId = body.call?.callId

        if (!ultravoxCallId) {
            return c.json({ error: 'Call ID is required' }, 400)
        }

        // Check if this call has already been processed
        if (processedCallIds.has(ultravoxCallId)) {
            console.log(`⏭️ Skipping duplicate webhook for call ID: ${ultravoxCallId}`)
            return c.json({
                success: true,
                message: 'Duplicate webhook, already processing'
            })
        }

        // Mark this call as being processed
        processedCallIds.add(ultravoxCallId)

        // Find the call record to get Twilio SID
        const collection = db.collection(COLLECTION_NAME)
        const callRecord = await collection.findOne({ ultravoxCallId })

        if (!callRecord) {
            console.error('❌ Call record not found for Ultravox ID:', ultravoxCallId)
            processedCallIds.delete(ultravoxCallId) // Remove from processed set if there's an error
            return c.json({ error: 'Call record not found' }, 404)
        }

        // Process and store call data in background
        processAndStoreCallData(ultravoxCallId, callRecord.twilioCallSid)
        .catch(error => {
            console.error('Background processing error:', error)
            processedCallIds.delete(ultravoxCallId) // Remove from processed set if there's an error
        })

        return c.json({
            success: true,
            message: 'Call end webhook received, processing data...'
        })

    } catch (error) {
        console.error('❌ Error in webhook handler:', error)
        return c.json({ error: error.message }, 500)
    }
})

// Get all calls
app.get('/api/calls', async (c) => {
    try {
        const collection = db.collection(COLLECTION_NAME)
        const calls = await collection
        .find({})
        .sort({ createdAt: -1 })
        .limit(50)
        .toArray()

        const formattedCalls = calls.map((call) => ({
            id: call._id,
            ultravoxCallId: call.ultravoxCallId,
            twilioCallSid: call.twilioCallSid,
            phoneNumber: call.phoneNumber,
            status: call.status,
            createdAt: call.createdAt,
            duration: call.callDetails?.duration || 0,
            shortSummary: call.aiAnalysis?.shortSummary || 'No summary available',
            language: call.aiAnalysis?.language || 'Unknown',
            totalMessages: call.aiAnalysis?.totalMessages || 0,
            endReason: call.callDetails?.endReason || 'unknown',
            price: call.callDetails?.price || '0.00'
        }))

        return c.json({
            success: true,
            calls: formattedCalls,
            total: formattedCalls.length
        })
    } catch (error) {
        console.error('❌ Error fetching calls:', error)
        return c.json({ error: error.message }, 500)
    }
})

// Get specific call details
app.get('/api/calls/:id', async (c) => {
    try {
        const { id } = c.req.param()
        const collection = db.collection(COLLECTION_NAME)

        const call = await collection.findOne({
            $or: [
                { ultravoxCallId: id },
                { twilioCallSid: id }
            ]
        })

        if (!call) {
            return c.json({ error: 'Call not found' }, 404)
        }

        return c.json({
            success: true,
            call
        })
    } catch (error) {
        console.error('❌ Error fetching call details:', error)
        return c.json({ error: error.message }, 500)
    }
})

// Improved backend endpoint for audio streaming
app.get('/api/calls/:id/recording', async (c) => {
    try {
        const { id } = c.req.param()
        const collection = db.collection(COLLECTION_NAME)

        // First find the call to get the Ultravox call ID
        const call = await collection.findOne({
            $or: [
                { ultravoxCallId: id },
                { twilioCallSid: id }
            ]
        })

        if (!call) {
            return c.json({ error: 'Call not found' }, 404)
        }

        console.log(`Fetching recording for call: ${call.ultravoxCallId}`)

        // Function to follow redirects and get the actual audio file
        const fetchWithRedirects = (url, maxRedirects = 10) => {
            return new Promise((resolve, reject) => {
                if (maxRedirects <= 0) {
                    return reject(new Error('Too many redirects'))
                }

                const options = {
                    method: 'GET',
                    headers: {
                        'X-API-Key': ULTRAVOX_API_KEY
                    }
                }

                const protocol = url.startsWith('https:') ? https : http
                const req = protocol.request(url, options, (response) => {
                    console.log(`Response status: ${response.statusCode}`)

                    // Handle redirect
                    if (response.statusCode === 301 || response.statusCode === 302) {
                        const location = response.headers.location
                        if (!location) {
                            return reject(new Error('Redirect with no location header'))
                        }
                        console.log(`Following redirect to: ${location}`)
                        return fetchWithRedirects(location, maxRedirects - 1)
                        .then(resolve)
                        .catch(reject)
                    }

                    // Handle success
                    if (response.statusCode === 200) {
                        const chunks = []
                        response.on('data', (chunk) => chunks.push(Buffer.from(chunk)))
                        response.on('end', () => resolve(Buffer.concat(chunks)))
                        return
                    }

                    // Handle error
                    let errorData = ''
                    response.on('data', chunk => errorData += chunk)
                    response.on('end', () => {
                        reject(new Error(`API error (${response.statusCode}): ${errorData}`))
                    })
                })

                req.on('error', reject)
                req.end()
            })
        }

        try {
            const audioBuffer = await fetchWithRedirects(`https://api.ultravox.ai/api/calls/${call.ultravoxCallId}/recording`)

            // Set appropriate headers for WAV file
            c.header('Content-Type', 'audio/wav')
            c.header('Content-Length', audioBuffer.length.toString())
            c.header('Content-Disposition', `attachment; filename="recording-${call.ultravoxCallId}.wav"`)

            return c.body(audioBuffer.toString())
        } catch (error) {
            console.error('Error fetching recording:', error)
            return c.json({
                error: 'Failed to fetch recording',
                message: error.message
            }, 500)
        }
    } catch (error) {
        console.error('❌ Error in recording endpoint:', error)
        return c.json({
            error: 'Recording not available',
            message: error.message
        }, 500)
    }
})

// Manual data refresh endpoint (useful for testing)
app.post('/api/calls/:id/refresh', async (c) => {
    try {
        const { id } = c.req.param()
        const collection = db.collection(COLLECTION_NAME)

        const call = await collection.findOne({
            $or: [
                { ultravoxCallId: id },
                { twilioCallSid: id }
            ]
        })

        if (!call) {
            return c.json({ error: 'Call not found' }, 404)
        }

        // Re-process the call data
        const updatedData = await processAndStoreCallData(
            call.ultravoxCallId,
            call.twilioCallSid
        )

        return c.json({
            success: true,
            message: 'Call data refreshed successfully',
            call: updatedData
        })
    } catch (error) {
        console.error('❌ Error refreshing call data:', error)
        return c.json({ error: error.message }, 500)
    }
})

// Start server and connect to database
async function startServer() {
    await connectToDatabase()
    console.log('🚀 Voice Assistant API Server is ready!')
}

// Initialize on startup
startServer()

serve({
    fetch: app.fetch,
    port: 5000
}, (info) => {
    console.log(`Server is running on Port: ${info.port}`)
})
