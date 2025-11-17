🏋️‍♂️ FormFit – AI Fitness Trainer

FormFit is a full-stack AI-powered fitness trainer that generates personalized workout plans, analyzes exercise form in real time using MediaPipe, and provides detailed fitness dashboards.

This repo contains:

apps/
 ├── api   → Node.js Backend
 └── web   → Next.js Frontend

🚀 Features

🤖 AI-generated workout plans (Gemini API)

🎥 Real-time form corrections using MediaPipe

📊 Fitness dashboard with charts & analytics

🔐 JWT authentication (login/register)

🔌 WebSocket live exercise tracking

🎨 Modern, responsive UI with Tailwind CSS

🏗️ Tech Stack
Frontend

Next.js 14

React 18

Tailwind CSS

Chart.js

Axios

Socket.IO Client

MediaPipe Vision

Backend

Node.js

Express.js

MongoDB + Mongoose

Socket.IO

JWT Auth

dotenv

bcryptjs

⚙️ Installation

Clone the repo:

git clone https://github.com/Nandishreddy2903/FormFit.git
cd FormFit

🛠️ Backend Setup (apps/api)
cd apps/api
npm install


Create .env:

MONGO_URI=<your_mongodb_url>
JWT_SECRET=<your_secret>
PORT=4000
GEMINI_API_KEY=<your_gemini_key>


Start the backend:

npm start


Runs on: http://localhost:4000

🌐 Frontend Setup (apps/web)
cd apps/web
npm install


Create .env.local:

NEXT_PUBLIC_API_BASE_URL=http://localhost:4000
NEXT_PUBLIC_SOCKET_URL=http://localhost:4000


Run the frontend:

npm run dev


Runs on: http://localhost:3000


📜 License

MIT © 2025
