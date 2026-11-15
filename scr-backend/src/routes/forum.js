import {
  getPosts,
  createPost,
  getPostDetail,
  addComment,
  toggleLike,
  deletePost
} from '../services/forumService.js';

export function setupRoutes(app, io) {
  // 论坛（动态）接口：鉴权走全局 validateIPAndSession（user-id + session-token 头）
  app.get('/api/forum/posts', (req, res) => {
    getPosts(req, res);
  });

  app.post('/api/forum/posts', (req, res) => {
    createPost(req, res);
  });

  app.get('/api/forum/posts/:id', (req, res) => {
    getPostDetail(req, res);
  });

  app.post('/api/forum/posts/:id/comments', (req, res) => {
    addComment(req, res);
  });

  app.post('/api/forum/posts/:id/like', (req, res) => {
    toggleLike(req, res);
  });

  app.delete('/api/forum/posts/:id', (req, res) => {
    deletePost(req, res);
  });
}
